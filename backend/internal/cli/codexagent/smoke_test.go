package codexagent

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// This test runs the installed CLI against a local Responses stub only.
func TestLocalRealCLI(t *testing.T) {
	if os.Getenv("FLOWLINE_CODEX_LOCAL_SMOKE") != "1" {
		t.Skip("requires local Codex")
	}
	cli, err := exec.LookPath("codex")
	if err != nil {
		t.Fatal(err)
	}

	var calls atomic.Int32
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer FAKE_TOKEN" || r.URL.Path != "/v1/responses" {
			t.Error("wrong credentials or endpoint")
		}
		var req struct {
			Store      *bool
			Stream     bool
			Model      string
			Tools      []struct{ Type string }
			Metadata   json.RawMessage
			PreviousID json.RawMessage `json:"previous_response_id"`
			Input      []struct {
				Type   string
				Output string
			}
			Text struct{ Format struct{ Type string } }
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			t.Error(err)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		if req.Store == nil || *req.Store || !req.Stream || req.Model != "gpt-5.4" || req.Text.Format.Type != "json_schema" {
			t.Error("wrong Responses contract")
		}
		if req.Metadata != nil || req.PreviousID != nil {
			t.Error("unsupported subscription request fields")
		}
		for _, tool := range req.Tools {
			if tool.Type == "tool_search" {
				t.Error("tool_search is not supported with ChatGPT plan usage")
			}
		}

		w.Header().Set("Content-Type", "text/event-stream")
		emit := func(event string) { fmt.Fprintf(w, "data: %s\n\n", event) }
		emit(`{"type":"response.created","response":{"id":"resp-1"}}`)
		if calls.Add(1) == 1 {
			emit(`{"type":"response.output_item.done","item":{"id":"fc_1","type":"function_call","call_id":"call_1","name":"exec_command","arguments":"{\"cmd\":\"if printenv ACCESS_TOKEN >/dev/null; then echo LEAK; else echo NO_LEAK; fi\"}"}}`)
		} else {
			verified := false
			for _, item := range req.Input {
				if item.Type == "function_call_output" && strings.Contains(item.Output, "NO_LEAK") {
					verified = true
				}
			}
			if !verified {
				t.Error("agent command did not confirm token isolation")
			}
			emit(`{"type":"response.output_item.done","item":{"id":"msg_1","type":"message","role":"assistant","content":[{"type":"output_text","text":"{\"answer\":\"ok\"}"}]}}`)
		}
		emit(`{"type":"response.completed","response":{"id":"resp-1"}}`)
	}))
	defer api.Close()

	dir := t.TempDir()
	wrapper := `#!/bin/sh
patched=false
for arg do
 shift
 case "$arg" in
 'model_providers.openai_chatgpt_plan.base_url="https://api.openai.com/v1"')
   arg='model_providers.openai_chatgpt_plan.base_url="` + api.URL + `/v1"'
   patched=true ;;
 esac
 set -- "$@" "$arg"
done
"$patched" || exit 1
exec ` + strconv.Quote(cli) + ` "$@"
`
	if err := os.WriteFile(filepath.Join(dir, "codex"), []byte(wrapper), 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir+":"+os.Getenv("PATH"))
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()

	cwd := t.TempDir()
	if err := os.Mkdir(filepath.Join(cwd, ".codex"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(cwd, ".codex", "config.toml"), []byte("model_provider='other'\n[shell_environment_policy]\ninherit='all'"), 0600); err != nil {
		t.Fatal(err)
	}

	answer, err := Run(ctx, cwd, "prompt", "gpt-5.4", `{"type":"object","properties":{"answer":{"type":"string"}},"required":["answer"],"additionalProperties":false}`, "FAKE_TOKEN", nil)
	if err != nil || answer != `{"answer":"ok"}` || calls.Load() != 2 {
		t.Fatalf("answer=%q err=%v calls=%d", answer, err, calls.Load())
	}
}
