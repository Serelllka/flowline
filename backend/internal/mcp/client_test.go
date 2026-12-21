package mcp

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

func TestLocalOnly(t *testing.T) {
	for _, raw := range []string{
		"https://127.0.0.1:4173", "http://example.org:4173", "http://127.0.0.1.example.org:9",
		"http://0.0.0.0:4173", "http://[::]:4173", "http://localhost:0", "http://localhost:99999",
		"http://user:pass@127.0.0.1:4173", "http://localhost:4173/api", "http://localhost:4173?arg=value",
		"http://localhost:4173/#token", "http://[::1%25zone]:4173", "http://127.0.0.1:4173/%2f",
	} {
		if _, err := newClient(raw, Permissions{}); err == nil {
			t.Errorf("accepted %q", raw)
		}
	}
	for _, raw := range []string{"http://127.0.0.1:4173", "http://[::1]:4173/", "http://localhost:4173"} {
		c, err := newClient(raw, Permissions{})
		if err != nil || c.http.Transport.(*http.Transport).Proxy != nil || strings.Contains(c.base, "localhost") {
			t.Fatalf("%v: %v", raw, err)
		}
	}
}

func TestNoRedirectOrPathInjection(t *testing.T) {
	var hits atomic.Int32
	trap := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { hits.Add(1) }))
	defer trap.Close()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/bootstrap" {
			t.Errorf("invalid input reached %s", r.URL)
		}
		http.Redirect(w, r, trap.URL, http.StatusTemporaryRedirect)
	}))
	s := connect(t, server.URL, Permissions{Write: true, Run: true})
	for _, bad := range []string{"../executors", "%2f", "foo?bar", "foo#bar", `a\b`, ".", "a/b", "a\nb", "", strings.Repeat("x", 101)} {
		s.failure(t, "validate_pipeline", object{"pipeline": object{"id": bad}}, "pipeline.id")
		s.failure(t, "get_run", object{"runId": bad}, "runId")
		s.failure(t, "get_artifact", object{"artifactId": "ok", "versionId": bad}, "versionId")
	}
	s.failure(t, "overview", object{"url": trap.URL}, "параметр")
	s.failure(t, "start_run", object{"pipelineId": "p", "repositoryId": "r", "branch": "main"}, "expectedUpdatedAt")
	s.failure(t, "get_node", object{"runId": "r", "nodeId": "n", "section": "all"}, "section")
	s.failure(t, "list_runs", object{"limit": 0}, "limit")
	s.failure(t, "overview", object{}, "307")
	if hits.Load() != 0 {
		t.Fatal("redirect followed")
	}
	server.Close()
	s.failure(t, "overview", object{}, "make run")
}

func TestPermissionsEnforcedOnDirectCalls(t *testing.T) {
	for _, permissions := range []Permissions{{}, {Write: true}, {Run: true}, {Write: true, Run: true}} {
		t.Run(fmt.Sprint(permissions), func(t *testing.T) {
			var in, out bytes.Buffer
			enc := json.NewEncoder(&in)
			request := func(id int, method string, params object) {
				if err := enc.Encode(object{"jsonrpc": "2.0", "id": id, "method": method, "params": params}); err != nil {
					t.Fatal(err)
				}
			}
			request(1, "initialize", object{"protocolVersion": "2025-06-18"})
			request(2, "tools/list", object{})
			allowed := map[string]bool{"save_pipeline": permissions.Write, "start_run": permissions.Run, "pause_run": permissions.Run, "cancel_run": permissions.Run, "continue_run": permissions.Run}
			count := 2
			for name, yes := range allowed {
				if !yes {
					count++
					request(count, "tools/call", object{"name": "flowline_" + name, "arguments": object{}})
				}
			}
			if err := Serve(t.Context(), &in, &out, "http://127.0.0.1:1", permissions); err != nil {
				t.Fatal(err)
			}
			dec := json.NewDecoder(&out)
			for i := 1; i <= count; i++ {
				var reply object
				if err := dec.Decode(&reply); err != nil {
					t.Fatal(err)
				}
				if i > 2 && asObject(reply["error"])["code"] != float64(-32602) {
					t.Fatalf("unavailable tool reachable: %v", reply)
				}
				if i != 2 {
					continue
				}
				found := map[string]bool{}
				for _, item := range asObject(reply["result"])["tools"].([]any) {
					tool := asObject(item)
					name := strings.TrimPrefix(tool["name"].(string), "flowline_")
					if found[name] || asObject(tool["inputSchema"])["additionalProperties"] != false {
						t.Fatal("invalid tool", name)
					}
					found[name] = true
					_, mutation := allowed[name]
					if asObject(tool["annotations"])["readOnlyHint"] == mutation {
						t.Fatal("wrong permission hint", name)
					}
				}
				for name, yes := range allowed {
					if found[name] != yes {
						t.Errorf("%s visibility mismatch", name)
					}
				}
				if !found["validate_pipeline"] || !found["preview_continuation"] {
					t.Fatal("missing read-only tools")
				}
			}
		})
	}
}

func TestProjectionAndRedaction(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/bootstrap":
			fmt.Fprint(w, `{"repositories":[{"name":"repo","remote":"private-remote"}],"executors":[{"id":"cli","model":"tiny","detail":"private-detail","config":"private-config"}],"pipelines":[{"id":"p","nodes":["private-task"]}],"configs":["private-config"],"runs":["private-run"]}`)
		case "/api/chatgpt/models":
			fmt.Fprint(w, `{"models":[{"id":"test-model","accessToken":"private-model"}],"account":"private-user"}`)
		case "/api/runs/r":
			fmt.Fprint(w, `{"id":"r","status":"success","context":{"repository":{"remote":"private-remote"}},"executorConfigs":[{"apiKeyEnv":"private-env","command":"private-path"}],"snapshot":{"nodes":[{"id":"a","prompt":"private-prompt"}]},"nodes":{"a":{"nodeId":"a","worktree":"private-dir","status":"success","logs":"Bearer private-bearer","inputs":{"password":"private-password"},"inputJson":{"n":9007199254740993,"accessToken":"private-token"},"outputs":{"result":"ok"},"preparedRequest":{"secret":"private-request"}}}}`)
		default:
			w.WriteHeader(400)
			fmt.Fprint(w, `{"error":"token=private-failure"}`)
		}
	}))
	defer server.Close()
	s := connect(t, server.URL, Permissions{})
	for _, name := range []string{"overview", "list_models", "get_run", "get_node"} {
		args := object{}
		if name == "get_run" || name == "get_node" {
			args["runId"] = "r"
		}
		for _, section := range []string{"input", "output", "logs"} {
			if name == "get_node" {
				args["nodeId"] = "a"
				args["section"] = section
			}
			result := s.send(t, "tools/call", object{"name": "flowline_" + name, "arguments": args})
			msg := fmt.Sprint(result)
			if result["isError"] != false || strings.Contains(msg, "private-") {
				t.Fatalf("%s leaked or failed: %s", name, msg)
			}
			if name == "get_node" && section == "input" && !strings.Contains(msg, "9007199254740993") {
				t.Fatal("lost precision", msg)
			}
			if name != "get_node" {
				break
			}
		}
	}
	failure := s.send(t, "tools/call", object{"name": "flowline_project_context", "arguments": object{"repositoryId": "repo"}})
	if failure["isError"] != true || strings.Contains(fmt.Sprint(failure), "private-") {
		t.Fatal("error not sanitized", failure)
	}
}

func TestMaskedRunCannotBeContinued(t *testing.T) {
	for _, field := range []string{"snapshot", "continuationOverrides"} {
		t.Run(field, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method != http.MethodGet || r.URL.Path != "/api/runs/r" {
					t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
					w.WriteHeader(http.StatusBadRequest)
					return
				}
				run := object{"id": "r", "status": "paused", "snapshot": object{"nodes": []any{}}}
				node := object{"id": "a", "prompt": "token=private-test"}
				if field == "snapshot" {
					run[field] = object{"nodes": []any{node}}
				} else {
					run[field] = object{"nodes": object{"a": node}}
				}
				if err := json.NewEncoder(w).Encode(run); err != nil {
					t.Error(err)
				}
			}))
			defer server.Close()
			s := connect(t, server.URL, Permissions{Run: true})
			result := s.call(t, "get_run", object{"runId": "r", "includeSnapshot": true})
			if result["redacted"] != true || strings.Contains(fmt.Sprint(result), "private-test") {
				t.Fatal("snapshot or overrides were not safely masked")
			}
			s.failure(t, "continue_run", object{
				"runId": "r", "checkpointId": "cp", "startNodeId": "a",
				"previewHash": "hash", "requestId": "retry",
			}, "[REDACTED]")
		})
	}
}

func TestOldBackendCannotOverwrite(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" {
			t.Error("mutation attempted against legacy service")
		}
		fmt.Fprint(w, `{"repositories":[],"pipelines":[]}`)
	}))
	defer server.Close()
	s := connect(t, server.URL, Permissions{Write: true})
	s.failure(t, "save_pipeline", examples(t, guide)[0], "атомарную")
}
