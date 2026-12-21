package mcp

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	httpapi "flowline/internal/api/http"
	"flowline/internal/model"
	"flowline/internal/repository/sqlite"
	"flowline/internal/service/run"
	"flowline/internal/testutil"
)

type session struct {
	in   *json.Encoder
	out  *json.Decoder
	next int
}

func connect(t *testing.T, url string, permissions Permissions) *session {
	t.Helper()
	reader, input := io.Pipe()
	output, writer := io.Pipe()
	done := make(chan error, 1)
	go func() {
		done <- Serve(t.Context(), reader, writer, url, permissions)
		writer.Close()
		reader.Close()
	}()
	t.Cleanup(func() {
		input.Close()
		output.Close()
		if err := <-done; err != nil {
			t.Error(err)
		}
	})
	s := &session{in: json.NewEncoder(input), out: json.NewDecoder(output)}
	s.out.UseNumber()
	s.send(t, "initialize", object{"protocolVersion": "2025-11-25", "capabilities": object{}, "clientInfo": object{"name": "test", "version": "1"}})
	if err := s.in.Encode(object{"jsonrpc": "2.0", "method": "notifications/initialized"}); err != nil {
		t.Fatal(err)
	}
	return s
}

func (s *session) send(t *testing.T, method string, params object) object {
	t.Helper()
	s.next++
	if err := s.in.Encode(object{"jsonrpc": "2.0", "id": s.next, "method": method, "params": params}); err != nil {
		t.Fatal(err)
	}
	var reply object
	if err := s.out.Decode(&reply); err != nil {
		t.Fatal(err)
	}
	if fmt.Sprint(reply["id"]) != fmt.Sprint(s.next) || reply["error"] != nil {
		t.Fatalf("%s: %v", method, reply)
	}
	return asObject(reply["result"])
}

func (s *session) call(t *testing.T, name string, args object) object {
	t.Helper()
	response := s.send(t, "tools/call", object{"name": "flowline_" + name, "arguments": args})
	if response["isError"] != false || response["structuredContent"] == nil {
		t.Fatalf("%s failed: %v", name, response["content"])
	}

	return asObject(response["structuredContent"])
}

func (s *session) failure(t *testing.T, name string, args object, reason string) {
	t.Helper()
	response := s.send(t, "tools/call", object{"name": "flowline_" + name, "arguments": args})
	if response["isError"] != true || !strings.Contains(fmt.Sprint(response["content"]), reason) {
		t.Fatalf("%s: expected tool error containing %q, got %v", name, reason, response)
	}
}

func (s *session) wait(t *testing.T, runID any, want string) object {
	t.Helper()
	deadline := time.Now().Add(20 * time.Second)
	for time.Now().Before(deadline) {
		r := s.call(t, "get_run", object{"runId": runID})
		if r["status"] == want {
			return r
		}
		switch r["status"] {
		case "success", "error", "cancelled", "interrupted":
			t.Fatalf("want %s, got %v", want, r)
		}
		time.Sleep(30 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for %s", want)
	return nil
}

func service(t *testing.T) (*httptest.Server, *sqlite.Store, model.Repository) {
	t.Helper()
	root := t.TempDir()
	store, err := sqlite.OpenStore(filepath.Join(root, "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	engine := run.NewEngine(store, root, filepath.Join(root, "settings.json"), nil, nil)
	server := httptest.NewServer(httpapi.NewServer(store, engine, nil, t.TempDir()))
	t.Cleanup(func() {
		server.Close()
		engine.Close()
		store.Close()
	})
	repo, _ := testutil.Repository(t)
	repo.ID = model.NewID()
	if err := store.SaveRepository(repo); err != nil {
		t.Fatal(err)
	}

	return server, store, repo
}

func examples(t *testing.T, content string) []object {
	t.Helper()
	var examples []object
	for _, part := range strings.Split(content, "```json\n")[1:] {
		var args object
		block, _, _ := strings.Cut(part, "```")
		if err := json.Unmarshal([]byte(block), &args); err != nil {
			t.Fatal(err)
		}
		examples = append(examples, args)
	}

	return examples
}

func TestAgentGuideWorkflow(t *testing.T) {
	server, store, repo := service(t)
	s := connect(t, server.URL, Permissions{Write: true, Run: true})
	resource := s.send(t, "resources/read", object{"uri": "flowline://guide"})
	docs := asObject(resource["contents"].([]any)[0])["text"].(string)
	samples := examples(t, docs)
	if len(samples) < 2 {
		t.Fatal("missing example pipelines")
	}
	overview := s.call(t, "overview", object{})
	if asObject(overview["repositories"].([]any)[0])["id"] != repo.ID {
		t.Fatal(overview)
	}
	for _, name := range []string{"repository_context", "project_context", "list_artifacts"} {
		s.call(t, name, object{"repositoryId": repo.ID})
	}
	s.call(t, "list_templates", object{})
	for _, sample := range samples[:2] {
		if result := s.call(t, "validate_pipeline", sample); result["valid"] != true {
			t.Fatal(result)
		}
	}
	if p, err := store.Pipelines(); err != nil || len(p) != 0 {
		t.Fatal("validation wrote a graph", err)
	}

	input := samples[0]
	s.call(t, "preview_context", object{"repositoryId": repo.ID, "pipeline": input["pipeline"]})
	saved := s.call(t, "save_pipeline", input)
	s.failure(t, "save_pipeline", input, "412")
	fetched := s.call(t, "get_pipeline", object{"pipelineId": saved["id"]})
	if fetched["updatedAt"] != saved["updatedAt"] {
		t.Fatal(fetched)
	}
	update := object{"pipeline": fetched, "expectedUpdatedAt": fetched["updatedAt"]}
	updated := s.call(t, "save_pipeline", update)
	s.failure(t, "save_pipeline", update, "412")

	start := object{"repositoryId": repo.ID, "pipelineId": saved["id"], "expectedUpdatedAt": saved["updatedAt"], "branch": "main"}
	s.failure(t, "start_run", start, "412")
	start["expectedUpdatedAt"] = updated["updatedAt"]
	r := s.call(t, "start_run", start)
	status := s.wait(t, r["id"], "success")
	if status["pipelineUpdatedAt"] != updated["updatedAt"] {
		t.Fatal(status)
	}
	savedRun, err := store.Run(r["id"].(string))
	if err != nil || savedRun.Status != "success" || savedRun.Context.Branch != "main" {
		t.Fatalf("%v %v", savedRun.Status, err)
	}
	runs := s.call(t, "list_runs", object{"pipelineId": saved["id"], "repositoryId": repo.ID, "limit": 1})
	if len(runs["runs"].([]any)) != 1 {
		t.Fatal(runs)
	}
	detail := object{"runId": r["id"], "nodeId": "verify", "section": "input"}
	resolved := s.call(t, "get_node", detail)
	if asObject(asObject(resolved["inputJson"])["data"])["message"] != "Flowline OK" {
		t.Fatal(resolved)
	}
	detail["section"] = "output"
	detail["attemptId"] = resolved["attemptId"]
	out := asObject(s.call(t, "get_node", detail)["outputs"])
	if out["stdout"] != "Flowline OK\n" || out["exitCode"] != "0" {
		t.Fatal(out)
	}
	for _, section := range []string{"logs", "diff"} {
		detail["section"] = section
		s.call(t, "get_node", detail)
	}
	s.call(t, "get_diff", object{"runId": r["id"]})

	args := object{"runId": r["id"], "checkpointId": status["checkpointId"], "startNodeId": "verify"}
	plan := s.call(t, "preview_continuation", args)
	if len(plan["errors"].([]any)) != 0 || fmt.Sprint(plan["reusedNodeIds"]) != "[task]" {
		t.Fatal(plan)
	}
	args["previewHash"], args["requestId"] = "stale", "resume-once"
	s.failure(t, "continue_run", args, "HTTP")
	args["previewHash"] = plan["hash"]
	child := s.call(t, "continue_run", args)
	if child["parentRunId"] != r["id"] || child["id"] == r["id"] {
		t.Fatal(child)
	}
	s.wait(t, child["id"], "success")
	retry := s.call(t, "continue_run", args)
	if retry["id"] != child["id"] {
		t.Fatal("duplicate continuation", retry)
	}
}

func TestMaskedPipelineCannotBeSavedOrStarted(t *testing.T) {
	server, store, repo := service(t)
	s := connect(t, server.URL, Permissions{Write: true, Run: true})
	const sentinel = "token=QA_REDACTION_SENTINEL_NOT_A_CREDENTIAL"
	raw, _ := json.Marshal(examples(t, guide)[0]["pipeline"])
	var p model.Pipeline
	if err := json.Unmarshal(raw, &p); err != nil {
		t.Fatal(err)
	}
	p.Nodes[0].Text = sentinel
	saved, err := store.SavePipelineVersion(p, nil)
	if err != nil {
		t.Fatal(err)
	}

	view := s.call(t, "get_pipeline", object{"pipelineId": p.ID})
	if view["redacted"] != true || !strings.Contains(fmt.Sprint(view), "[REDACTED]") || strings.Contains(fmt.Sprint(view), "SENTINEL") {
		t.Fatal("unsafe or unmarked graph")
	}
	view["name"] = "Edited"
	update := object{"pipeline": view, "expectedUpdatedAt": saved.UpdatedAt}
	s.failure(t, "save_pipeline", update, "скрыт")
	delete(view, "redacted")
	asObject(view["nodes"].([]any)[0])["text"] = "completely new text"
	s.failure(t, "save_pipeline", update, "скрыт")
	s.failure(t, "start_run", object{"repositoryId": repo.ID, "pipelineId": p.ID, "branch": "main", "expectedUpdatedAt": saved.UpdatedAt}, "скрыт")

	got, err := store.Pipeline(p.ID)
	if err != nil || got.Nodes[0].Text != sentinel || got.Name != p.Name || got.UpdatedAt != saved.UpdatedAt {
		t.Fatal("masked graph changed")
	}
	if history, err := store.Runs(); err != nil || len(history) > 0 {
		t.Fatal("masked graph ran")
	}
	view["id"] = "new-graph"
	asObject(view["nodes"].([]any)[0])["text"] = "[REDACTED]"
	s.failure(t, "save_pipeline", object{"pipeline": view}, "скрыт")
}

func TestRunControlsAndDiff(t *testing.T) {
	server, _, repo := service(t)
	s := connect(t, server.URL, Permissions{Write: true, Run: true})
	start := func(key, cmd string) any {
		t.Helper()
		sample := examples(t, guide)[0]
		p := asObject(sample["pipeline"])
		p["id"] = key
		asObject(p["nodes"].([]any)[1])["command"] = cmd
		saved := s.call(t, "save_pipeline", sample)
		r := s.call(t, "start_run", object{"repositoryId": repo.ID, "pipelineId": key, "branch": "main", "expectedUpdatedAt": saved["updatedAt"]})
		return r["id"]
	}

	paused := start("pause", "sleep 1")
	s.call(t, "pause_run", object{"runId": paused})
	s.wait(t, paused, "paused")

	cancelled := start("cancel", "sleep 20")
	until := time.Now().Add(10 * time.Second)
	for {
		r := s.call(t, "get_run", object{"runId": cancelled})
		if asObject(asObject(r["nodes"])["verify"])["status"] == "running" {
			break
		}
		if time.Now().After(until) {
			t.Fatal("CMD did not start", r)
		}
		time.Sleep(30 * time.Millisecond)
	}
	s.call(t, "cancel_run", object{"runId": cancelled})
	s.wait(t, cancelled, "cancelled")

	failed := start("failure", "printf 'diagnostic' >&2; exit 7")
	s.wait(t, failed, "error")
	logs := s.call(t, "get_node", object{"runId": failed, "nodeId": "verify", "section": "logs"})
	if fmt.Sprint(logs["exitCode"]) != "7" || !strings.Contains(fmt.Sprint(logs["stderr"]), "diagnostic") {
		t.Fatal(logs)
	}

	changed := start("change", "printf 'changed-by-test' > base.txt")
	s.wait(t, changed, "success")
	snapshot := s.call(t, "get_run", object{"runId": changed, "includeSnapshot": true})
	if asObject(snapshot["snapshot"])["id"] != "change" || snapshot["executorConfigs"] != nil {
		t.Fatal("missing or unsafe snapshot")
	}
	diff := s.call(t, "get_diff", object{"runId": changed})
	if !strings.Contains(fmt.Sprint(diff["diff"]), "+changed-by-test") || testutil.Git(t, repo.Path, "status", "--porcelain") != "" {
		t.Fatal("expected isolated diff", diff)
	}
}
