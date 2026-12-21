package chatgpt

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"flowline/internal/cli/codexagent"
	"flowline/internal/client/chatgpt/auth"
	"flowline/internal/model"
)

type testSession struct {
	session
	refreshed int
}

func (s *testSession) AgentToken(ctx context.Context) (string, error) { return s.Token(ctx) }

func (s *testSession) Status() auth.Status                   { return auth.Status{Connected: true} }
func (s *testSession) Token(context.Context) (string, error) { return "private-access", nil }
func (s *testSession) Disconnect(context.Context) error      { return nil }
func (s *testSession) Refresh(_ context.Context, stale string) (string, error) {
	if stale != "private-access" {
		return "", errors.New("unexpected stale token")
	}
	s.refreshed++
	return "rotated-access", nil
}

type roundTrip func(*http.Request) (*http.Response, error)

func (f roundTrip) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func reply(code int, body string) (*http.Response, error) {
	return &http.Response{StatusCode: code, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(body))}, nil
}

func testNode(mode string) model.Node {
	return model.Node{
		ID: "step", Type: "ai", Name: "Test", Executor: "sub", ChatGPTMode: mode, ChatGPTModel: "gpt-test.1",
		Outputs: []model.Output{{ID: "out", Name: "answer"}},
	}
}

func TestConnectedAccountProvidesExecutorWithoutSavedProfiles(t *testing.T) {
	c := New(t.TempDir())
	if config := c.AutomaticProfile(nil); config != nil {
		t.Fatal("disconnected account advertised")
	}

	c.account = &testSession{}
	for _, configs := range [][]model.ExecutorConfig{nil, {}, model.DefaultExecutorConfigs()} {
		config := c.AutomaticProfile(configs)
		if config == nil || *config != (model.ExecutorConfig{ID: "chatgpt", Kind: "chatgpt", Name: "ChatGPT"}) {
			t.Fatalf("expected a stable, credential-free profile, got %+v", config)
		}

		info := c.Executor(*config).Info()
		if !info.Available || info.ID != config.ID || info.Kind != config.Kind {
			t.Fatalf("profile cannot be selected: %+v", info)
		}
	}

	saved := []model.ExecutorConfig{{ID: "custom", Kind: "chatgpt", Name: "Personal"}}
	if config := c.AutomaticProfile(saved); config != nil {
		t.Fatalf("duplicate profile: %+v", config)
	}

	reserved := []model.ExecutorConfig{{ID: "chatgpt", Kind: "codex", Name: "Custom CLI", Command: "codex"}}
	config := c.AutomaticProfile(reserved)
	if config == nil || config.ID == "chatgpt" || model.ValidateExecutorConfigs(append(reserved, *config)) != nil {
		t.Fatalf("overwrote a custom executor: %+v", config)
	}
}

func TestModelRequestAndCatalog(t *testing.T) {
	session := &testSession{}
	var prepared []model.PreparedRequest
	var logs strings.Builder
	c := New(t.TempDir())
	c.account = session
	var calls int
	c.httpClient.Transport = roundTrip(func(req *http.Request) (*http.Response, error) {
		calls++
		if req.URL.Host != "api.openai.com" || req.URL.Scheme != "https" || req.URL.RawQuery != "" {
			t.Fatalf("unexpected destination %v", req.URL)
		}

		if req.URL.Path == "/v1/models" {
			if req.Method != "GET" || req.Header.Get("Authorization") != "Bearer private-access" {
				t.Fatal("catalog not using session")
			}
			return reply(200, `{"models":[{"slug":"gpt-test.1","display_name":"Test","visibility":"list"},{"slug":"internal","visibility":"hidden"},{"slug":"gpt-test.2","visibility":"list"}]}`)
		}
		if len(prepared) != 1 || req.Method != "POST" || req.URL.Path != "/v1/responses" || req.Header.Get("Accept") != "text/event-stream" {
			t.Fatal("wrong inference endpoint or missing snapshot")
		}
		var body struct {
			Model  string
			Store  *bool
			Stream bool
			Tools  json.RawMessage
			Input  []struct{ Role, Content string }
			Text   struct {
				Format struct {
					Type   string
					Strict bool
					Schema struct{ Required []string }
				}
			}
		}
		if err := json.NewDecoder(req.Body).Decode(&body); err != nil {
			t.Fatal(err)
		}
		if body.Model != "gpt-test.1" || body.Store == nil || *body.Store || !body.Stream || body.Tools != nil || len(body.Input) != 1 || body.Input[0].Role != "user" || body.Input[0].Content != "Task with password=verysecret" || body.Text.Format.Type != "json_schema" || !body.Text.Format.Strict || strings.Join(body.Text.Format.Schema.Required, ",") != "answer" {
			t.Fatalf("wrong Responses payload: %+v", body)
		}
		if calls == 2 {
			return reply(401, `{"error":{"code":"invalid_token"}}`)
		}
		if calls != 3 || req.Header.Get("Authorization") != "Bearer rotated-access" {
			t.Fatal("expected a single retry with new token")
		}
		return reply(200, ": hello\r\n\r\ndata: "+`{"type":"response.output_text.delta","delta":"{\"answer\":"}`+"\n\ndata: "+`{"type":"response.output_text.delta","delta":"\"готово\"}"}`+"\n\ndata: "+`{"type":"response.completed","response":{"status":"completed"}}`+"\n\n")
	})
	models, err := c.Models(t.Context())
	if err != nil || len(models) != 2 || models[0].Name != "Test" || models[1].Name != "gpt-test.2" {
		t.Fatalf("catalog: %v %v", models, err)
	}
	ctx := model.WithRequestRecorder(t.Context(), func(p model.PreparedRequest) error {
		prepared = append(prepared, p)
		return nil
	})
	executor := c.Executor(model.ExecutorConfig{ID: "sub", Kind: "chatgpt"})
	outputs, code, err := executor.Execute(ctx, testNode("model"), "/ignored", "Task with password=verysecret", func(s string) { logs.WriteString(s) })
	if err != nil || code != 0 || outputs["answer"] != "готово" || session.refreshed != 1 || calls != 3 {
		t.Fatalf("result=%v code=%d calls=%d err=%v", outputs, code, calls, err)
	}
	snapshot, _ := json.Marshal(prepared)
	for _, secret := range []string{"private-access", "rotated-access", "verysecret"} {
		if strings.Contains(string(snapshot)+logs.String(), secret) {
			t.Fatal("secret in snapshot or logs")
		}
	}
	if prepared[0].Kind != "chatgpt-model" || !prepared[0].Redacted {
		t.Fatal("missing redacted model request")
	}
}

func TestResponseRequiresCompletionAndNamedOutput(t *testing.T) {
	for _, test := range []struct {
		name    string
		status  int
		body    string
		limited bool
	}{
		{"limit before stream", 429, `{"error":{"code":"subscription_sharing_usage_limit_exceeded","message":"secret value"}}`, true},
		{"limit after delta", 200, "data: " + `{"type":"response.output_text.delta","delta":"{}"}` + "\n\ndata: " + `{"type":"response.failed","response":{"error":{"code":"subscription_sharing_usage_limit_exceeded"}}}` + "\n\n", true},
		{"ordinary 429", 429, `{"detail":"secret value"}`, false},
		{"abrupt end", 200, "data: " + `{"type":"response.output_text.delta","delta":"{\"answer\":\"yes\"}"}` + "\n\n", false},
		{"refusal", 200, "data: " + `{"type":"response.refusal.done"}` + "\n\n", false},
		{"incomplete", 200, "data: " + `{"type":"response.incomplete"}` + "\n\n", false},
		{"bad outputs", 200, "data: " + `{"type":"response.completed","response":{"output":[{"type":"message","content":[{"type":"output_text","text":"{\"wrong\":1}"}]}]}}` + "\n\n", false},
	} {
		t.Run(test.name, func(t *testing.T) {
			c := New(t.TempDir())
			c.account = &testSession{}
			c.httpClient.Transport = roundTrip(func(r *http.Request) (*http.Response, error) { return reply(test.status, test.body) })
			outputs, code, err := c.Executor(model.ExecutorConfig{}).Execute(t.Context(), testNode("model"), "", "prompt", nil)
			if outputs != nil || code == 0 || err == nil || errors.Is(err, ErrUsageLimit) != test.limited || strings.Contains(err.Error(), "secret value") {
				t.Fatalf("result=%v code=%d error=%v", outputs, code, err)
			}
		})
	}
}

func TestAgentUsesSameAccountAndNeverRetriesCommands(t *testing.T) {
	for _, failure := range []error{nil, codexagent.ErrUnauthorized, codexagent.ErrUsageLimit} {
		t.Run(fmt.Sprint(failure), func(t *testing.T) {
			s := &testSession{}
			c := New(t.TempDir())
			c.account = s
			calls := 0
			var prepared model.PreparedRequest
			var logs strings.Builder
			ctx := model.WithRequestRecorder(t.Context(), func(p model.PreparedRequest) error { prepared = p; return nil })
			c.runAgent = func(_ context.Context, cwd, prompt, name, schema, token string, log func(string)) (string, error) {
				calls++
				if prepared.Kind != "chatgpt-agent" || string(prepared.OutputSchema) != schema || prepared.Stdin != prompt || cwd != "/worktree" || name != "gpt-test.1" || token != "private-access" {
					t.Fatal("unexpected agent context")
				}
				log("log " + token)
				return `{"answer":"ok"}`, failure
			}
			result, code, err := c.Executor(model.ExecutorConfig{}).Execute(ctx, testNode("agent"), "/worktree", "Task", func(s string) { logs.WriteString(s) })
			if calls != 1 || strings.Contains(logs.String()+fmt.Sprint(prepared, err), "private-access") {
				t.Fatal("replayed agent or leaked auth")
			}
			if failure == nil && (code != 0 || err != nil || result["answer"] != "ok") {
				t.Fatal("agent did not complete")
			}
			if failure != nil && (code == 0 || err == nil || result != nil) {
				t.Fatal("failed agent reported success")
			}
			if (failure == codexagent.ErrUnauthorized) != (s.refreshed == 1) || (failure == codexagent.ErrUsageLimit) != errors.Is(err, ErrUsageLimit) {
				t.Fatal("unexpected failure mapping")
			}
		})
	}
}

func TestDisconnectStopsRunningAgent(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	c := New(t.TempDir())
	c.account = &testSession{}
	started := make(chan struct{})
	stopped := make(chan error, 1)
	c.runAgent = func(ctx context.Context, _, _, _, _, _ string, _ func(string)) (string, error) {
		close(started)
		<-ctx.Done()
		return "", ctx.Err()
	}
	go func() {
		_, _, err := c.Executor(model.ExecutorConfig{}).Execute(ctx, testNode("agent"), "/worktree", "task", nil)
		stopped <- err
	}()
	select {
	case <-started:
	case <-ctx.Done():
		t.Fatal("agent did not start")
	}
	if err := c.Disconnect(ctx); err != nil {
		t.Fatal(err)
	}
	if err := <-stopped; !errors.Is(err, errDisconnected) {
		t.Fatalf("running agent survived signout: %v", err)
	}
}

func TestRecordingFailureStopsBeforeOutboundIO(t *testing.T) {
	c := &Client{}
	ctx := model.WithRequestRecorder(t.Context(), func(model.PreparedRequest) error { return errors.New("storage failed") })
	for _, mode := range []string{"model", "agent"} {
		_, _, err := c.Executor(model.ExecutorConfig{}).Execute(ctx, testNode(mode), "", "Test", nil)
		if err == nil || !strings.Contains(err.Error(), "storage failed") {
			t.Fatalf("recorder not respected in %s", mode)
		}
	}
}
