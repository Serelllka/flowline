package chatcompletion

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"runtime"
	"strings"
	"testing"
	"time"

	"flowline/internal/model"
)

func policyCheckFixture() (model.Node, model.CheckPolicy) {
	node, _ := apiLoopCheck()
	return node, model.CheckPolicy{DecisionOutputID: "verdict-id", FeedbackOutputID: "feedback-id"}
}

func TestPolicyCheckCompletedFailuresRequireConfiguredNegativeDecision(t *testing.T) {
	if runtime.GOOS != "darwin" {
		t.Skip("actual sandbox checks require macOS")
	}
	for _, scenario := range []struct {
		name, decision, feedback string
		configured, accept       bool
	}{
		{"negative", `{"result":false}`, "Fix test", true, true},
		{"unconfigured", `{"result":false}`, "Fix test", false, false},
		{"false approval", `{"result":true}`, "Fine", true, false},
		{"empty feedback", `{"result":false}`, " \n", true, false},
		{"invalid decision", `{"result":"false"}`, "Fix", true, false},
		{"bad JSON", "not JSON", "Fix", true, false},
	} {
		t.Run(scenario.name, func(t *testing.T) {
			node, policy := policyCheckFixture()
			calls := 0
			executor := apiTestExecutor(t, func(request *http.Request) (*http.Response, error) {
				calls++
				if calls == 1 {
					return apiTestResponse(request, 200, apiTestChoice(t, apiMessage{Role: "assistant", ToolCalls: []apiToolCall{apiTestCall("test", "run_check", `{"argv":["/bin/sh","-c","printf 'actual failure' >&2; exit 7"]}`)}}, "tool_calls")), nil
				}
				content, _ := json.Marshal(map[string]string{"decision": scenario.decision, "findings": scenario.feedback})
				return apiTestResponse(request, 200, apiTestChoice(t, apiMessage{Role: "assistant", Content: string(content)}, "stop")), nil
			})
			var outputs map[string]string
			var code int
			var err error
			if scenario.configured {
				outputs, code, err = executor.ExecutePolicyCheck(context.Background(), node, t.TempDir(), "Check", policy, nil)
			} else {
				outputs, code, err = executor.Execute(context.Background(), node, t.TempDir(), "Check", nil)
			}
			if calls != 2 {
				t.Fatalf("calls=%d, err=%v", calls, err)
			}
			if !scenario.accept {
				if err == nil || code == 0 || outputs != nil {
					t.Fatalf("failure accepted: %v %d %v", outputs, code, err)
				}
				return
			}
			if err != nil || code != 0 || outputs["decision"] != scenario.decision || !strings.Contains(outputs["findings"], "actual failure") || !strings.Contains(outputs["findings"], "exit_code=7") {
				t.Fatalf("actual check evidence missing: %v %d %v", outputs, code, err)
			}
		})
	}
}

func TestPolicyCheckInfrastructureFailuresStayErrors(t *testing.T) {
	for _, scenario := range []string{"auth", "transport", "malformed response", "launch", "timeout"} {
		t.Run(scenario, func(t *testing.T) {
			if (scenario == "launch" || scenario == "timeout") && runtime.GOOS != "darwin" {
				t.Skip("sandbox requires macOS")
			}
			node, policy := policyCheckFixture()
			ctx := context.Background()
			if scenario == "timeout" {
				var cancel context.CancelFunc
				ctx, cancel = context.WithTimeout(ctx, 150*time.Millisecond)
				defer cancel()
			}
			calls := 0
			executor := apiTestExecutor(t, func(request *http.Request) (*http.Response, error) {
				calls++
				switch scenario {
				case "auth":
					return apiTestResponse(request, 401, "denied"), nil
				case "transport":
					return nil, errors.New("transport unavailable")
				case "malformed response":
					return apiTestResponse(request, 200, "not JSON"), nil
				}
				if calls == 1 {
					arguments := `{"argv":["/missing/flowline-test-executable"]}`
					if scenario == "timeout" {
						arguments = `{"argv":["/bin/sleep","10"]}`
					}
					return apiTestResponse(request, 200, apiTestChoice(t, apiMessage{Role: "assistant", ToolCalls: []apiToolCall{apiTestCall("check", "run_check", arguments)}}, "tool_calls")), nil
				}
				return apiTestResponse(request, 200, apiTestChoice(t, apiMessage{Role: "assistant", Content: `{"decision":"{\"result\":false}","findings":"Please fix"}`}, "stop")), nil
			})
			outputs, code, err := executor.ExecutePolicyCheck(ctx, node, t.TempDir(), "Check", policy, nil)
			if err == nil || code == 0 || outputs != nil {
				t.Fatalf("infrastructure converted to review: %v %d %v", outputs, code, err)
			}
			if scenario == "launch" && calls != 2 {
				t.Fatalf("did not evaluate negative response after launch failure: %d %v", calls, err)
			}
			if scenario == "timeout" && !errors.Is(err, context.DeadlineExceeded) {
				t.Fatalf("timeout cause lost: %v", err)
			}
		})
	}
}

func TestPolicyCheckCanRecoverFromFileReadError(t *testing.T) {
	node, policy := policyCheckFixture()
	calls := 0
	executor := apiTestExecutor(t, func(request *http.Request) (*http.Response, error) {
		calls++
		if calls == 1 {
			return apiTestResponse(request, 200, apiTestChoice(t, apiMessage{Role: "assistant", ToolCalls: []apiToolCall{apiTestCall("read", "read_file", `{"path":"does-not-exist.txt"}`)}}, "tool_calls")), nil
		}
		var body struct {
			Messages []apiMessage `json:"messages"`
		}
		if err := json.NewDecoder(request.Body).Decode(&body); err != nil {
			t.Fatal(err)
		}
		if len(body.Messages) < 1 || !strings.HasPrefix(body.Messages[len(body.Messages)-1].Content.(string), "ERROR:") {
			t.Fatal("model did not receive recoverable read failure")
		}
		return apiTestResponse(request, 200, apiTestChoice(t, apiMessage{Role: "assistant", Content: `{"decision":"{\"result\":true}","findings":"No issues"}`}, "stop")), nil
	})
	outputs, code, err := executor.ExecutePolicyCheck(context.Background(), node, t.TempDir(), "Check", policy, nil)
	if err != nil || code != 0 || outputs["decision"] != `{"result":true}` || calls != 2 {
		t.Fatalf("recoverable read poisoned result: %v %d %v", outputs, code, err)
	}
}

func TestAPIRecordsActualRequestBeforeEveryTransport(t *testing.T) {
	var recorded []model.PreparedRequest
	calls := 0
	ctx := model.WithRequestRecorder(context.Background(), func(request model.PreparedRequest) error {
		if calls != len(recorded) {
			t.Fatal("recording occurred after transport")
		}
		recorded = append(recorded, request)
		return nil
	})
	executor := apiTestExecutor(t, func(request *http.Request) (*http.Response, error) {
		if len(recorded) != calls+1 {
			t.Fatal("transport preceded durable request")
		}
		body, err := io.ReadAll(request.Body)
		if err != nil {
			t.Fatal(err)
		}
		snapshot := recorded[calls]
		if !bytes.Equal(body, snapshot.Payload) || snapshot.Sequence != calls+1 || snapshot.Model != "fixture-model" || snapshot.Kind != "openai-compatible" || snapshot.CreatedAt == "" {
			t.Fatalf("recorded request differs from actual: %+v", snapshot)
		}
		if bytes.Contains(snapshot.Payload, []byte("opaque-flowline-credential")) {
			t.Fatal("credential in saved body")
		}
		var payload map[string]json.RawMessage
		if err := json.Unmarshal(body, &payload); err != nil {
			t.Fatal(err)
		}
		if len(payload["tools"]) == 0 || string(payload["thinking"]) != `{"type":"disabled"}` {
			t.Fatal("recording omitted actual tools/provider fields")
		}
		calls++
		if calls == 1 {
			return apiTestResponse(request, 200, apiTestChoice(t, apiMessage{Role: "assistant", ToolCalls: []apiToolCall{apiTestCall("read", "read_file", `{"path":"missing"}`)}}, "tool_calls")), nil
		}
		return apiTestResponse(request, 200, apiTestChoice(t, apiMessage{Role: "assistant", Content: `{"result":"done"}`}, "stop")), nil
	})
	outputs, code, err := executor.Execute(ctx, apiTestNode(), t.TempDir(), "Actual prompt", nil)
	if err != nil || code != 0 || outputs["result"] != "done" || len(recorded) != 2 {
		t.Fatalf("execution: %v %d %v records=%d", outputs, code, err, len(recorded))
	}
}

func TestAPIRecorderFailurePreventsTransport(t *testing.T) {
	failure := errors.New("database unavailable")
	ctx := model.WithRequestRecorder(context.Background(), func(model.PreparedRequest) error { return failure })
	executor := apiTestExecutor(t, func(*http.Request) (*http.Response, error) {
		t.Fatal("transport after persistence failure")
		return nil, nil
	})
	outputs, code, err := executor.Execute(ctx, apiTestNode(), t.TempDir(), "Prompt", nil)
	if !errors.Is(err, failure) || code == 0 || outputs != nil {
		t.Fatalf("persistence failure lost: %v %d %v", outputs, code, err)
	}
}
