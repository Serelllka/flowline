package codexagent

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestMain(m *testing.M) {
	if len(os.Args) > 1 && os.Args[1] == "app-server" {
		fakeServer()
		os.Exit(0)
	}

	os.Exit(m.Run())
}

func fakeServer() {
	decoder := json.NewDecoder(os.Stdin)
	encoder := json.NewEncoder(os.Stdout)
	read := func(method string) params {
		var req struct {
			Method string
			Params params
		}
		if decoder.Decode(&req) != nil || req.Method != method {
			os.Exit(1)
		}
		return req.Params
	}
	emit := func(id int, result params) { _ = encoder.Encode(params{"id": id, "result": result}) }

	args := strings.Join(os.Args, " ")
	for _, part := range []string{"app-server --listen stdio://", "https://api.openai.com/v1", `shell_environment_policy.inherit="none"`} {
		if !strings.Contains(args, part) {
			os.Exit(1)
		}
	}
	if os.Getenv("ACCESS_TOKEN") != "flowline-fake-secret" || strings.Contains(args, "flowline-fake-secret") ||
		os.Getenv("OPENAI_API_KEY") != "" || os.Getenv("CODEX_API_KEY") != "" ||
		os.Getenv("HOME") != os.Getenv("CODEX_HOME") {
		os.Exit(1)
	}

	fmt.Fprintln(os.Stderr, "flowline-fake-secret")
	if read("initialize")["clientInfo"].(map[string]any)["name"] != "Flowline" {
		os.Exit(1)
	}
	emit(1, params{"userAgent": "fake"})
	read("initialized")

	th := read("thread/start")
	if th["sandbox"] != "workspace-write" || th["ephemeral"] != true || th["approvalPolicy"] != "never" || th["modelProvider"] != provider {
		os.Exit(1)
	}
	mode := th["model"].(string)
	emit(2, params{"model": mode, "modelProvider": th["modelProvider"], "cwd": th["cwd"], "sandbox": params{"type": "workspaceWrite", "networkAccess": mode == "unsafe"}, "approvalPolicy": "never", "thread": params{"id": "thread", "ephemeral": true}})

	request := read("turn/start")
	if request["input"].([]any)[0].(map[string]any)["text"] != "prompt" || request["outputSchema"].(map[string]any)["type"] != "object" {
		os.Exit(1)
	}
	emit(3, params{"turn": params{"id": "turn"}})
	switch mode {
	case "wait":
		_ = os.WriteFile(filepath.Join(th["cwd"].(string), "started"), nil, 0600)
		time.Sleep(20 * time.Second)
	case "unexpected":
		_ = encoder.Encode(params{"id": 42, "method": "item/commandExecution/requestApproval"})
	}

	item := func(kind, text, phase string) {
		_ = encoder.Encode(params{"method": "item/completed", "params": params{"threadId": "thread", "turnId": "turn", "item": params{"type": kind, "text": text, "phase": phase}}})
	}
	item("commandExecution", "flowline-fake-secret", "")
	item("agentMessage", "ignore", "commentary")
	switch mode {
	case "leak":
		item("agentMessage", "flowline-fake-secret", "final_answer")
	case "empty":
	case "eof":
		return
	default:
		item("agentMessage", `{"result":"ok"}`, "final_answer")
	}

	turn := params{"id": "turn", "status": "completed"}
	switch mode {
	case "unauthorized", "subscription_sharing_usage_limit_exceeded", "bad":
		turn["status"] = "failed"
		turn["error"] = params{"message": "flowline-fake-secret " + mode}
	}
	_ = encoder.Encode(params{"method": "turn/completed", "params": params{"threadId": "thread", "turn": turn}})
}

func fakeCodex(t *testing.T) string {
	t.Helper()
	bin := t.TempDir()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(exe, filepath.Join(bin, "codex")); err != nil {
		t.Fatal(err)
	}

	t.Setenv("PATH", bin+":"+os.Getenv("PATH"))
	t.Setenv("OPENAI_API_KEY", "must-not-inherit")
	t.Setenv("CODEX_API_KEY", "must-not-inherit")
	return t.TempDir()
}

func TestAgent(t *testing.T) {
	cwd := fakeCodex(t)
	for _, mode := range []string{"ok", "unauthorized", "subscription_sharing_usage_limit_exceeded", "bad", "unsafe", "unexpected", "empty", "leak", "eof"} {
		t.Run(mode, func(t *testing.T) {
			var logs strings.Builder
			out, err := Run(t.Context(), cwd, "prompt", mode, `{"type":"object"}`, "flowline-fake-secret", func(s string) { logs.WriteString(s) })
			if strings.Contains(logs.String()+out, "flowline-fake-secret") || err != nil && strings.Contains(err.Error(), "flowline-fake-secret") {
				t.Fatal("secret escaped")
			}

			switch mode {
			case "ok":
				if err != nil || out != `{"result":"ok"}` || logs.Len() == 0 {
					t.Fatalf("out %s logs %s err %v", out, logs.String(), err)
				}
			case "unauthorized":
				if !errors.Is(err, ErrUnauthorized) {
					t.Fatal(err)
				}
			case "subscription_sharing_usage_limit_exceeded":
				if !errors.Is(err, ErrUsageLimit) {
					t.Fatal(err)
				}
			default:
				if err == nil || out != "" {
					t.Fatalf("out %s err %v", out, err)
				}
			}
		})
	}
}

func TestCancel(t *testing.T) {
	cwd := fakeCodex(t)
	ctx, cancel := context.WithTimeout(t.Context(), 4*time.Second)
	defer cancel()

	ch := make(chan error, 1)
	go func() {
		_, err := Run(ctx, cwd, "prompt", "wait", `{"type":"object"}`, "flowline-fake-secret", nil)
		ch <- err
	}()
	for {
		if _, err := os.Stat(filepath.Join(cwd, "started")); err == nil {
			break
		}
		select {
		case <-ctx.Done():
			t.Fatal("agent not started")
		case <-time.After(10 * time.Millisecond):
		}
	}

	cancel()
	if err := <-ch; !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
}
