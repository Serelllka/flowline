package httpapi

import (
	"encoding/json"
	"net/http"
	"reflect"
	"strings"
	"testing"

	"flowline/internal/model"
)

func TestHTTPVersionedArtifactContextContinuationAndSummary(t *testing.T) {
	engine, store, repo, p := httpFixture(t)
	handler := NewServer(store, engine, nil, t.TempDir())
	call := func(method, path string, body any, want int, target any) {
		t.Helper()
		response := requestAPI(t, handler, method, path, body)
		if response.Code != want {
			t.Fatalf("%s %s: %d %s", method, path, response.Code, response.Body.String())
		}
		if target != nil {
			if err := json.Unmarshal(response.Body.Bytes(), target); err != nil {
				t.Fatal(err)
			}
		}
	}
	var manual model.ArtifactVersion
	call("POST", "/api/repositories/"+repo.ID+"/artifacts", map[string]any{"name": "Requirements", "kind": "markdown", "content": "# Exact {{literal}}\n9007199254740993"}, 201, &manual)
	var project model.ProjectContextRevision
	call("PUT", "/api/repositories/"+repo.ID+"/project-context", map[string]any{"expectedRevision": 0, "instructions": "Use the pinned document", "artifacts": []model.ArtifactBinding{{Name: "requirements", VersionID: manual.ID}}}, 200, &project)
	p.Nodes = []model.Node{
		{ID: "writer", Name: "Document", Type: "text", Text: "# Report\n{{literal}}", Outputs: []model.Output{{ID: "text-out", Name: "text"}}, ArtifactOutputs: []model.ArtifactDeclaration{{ID: "report", Name: "Report", Kind: "markdown", OutputID: "text-out"}}},
		{ID: "reader", Name: "Reader", Type: "cmd", Command: "cat", Outputs: []model.Output{{ID: "stdout", Name: "stdout"}}, ArtifactInputs: []model.ArtifactBinding{{Name: "report", NodeID: "writer", DeclarationID: "report"}}},
	}
	p.Edges = []model.Edge{{From: "writer", To: "reader"}}
	call("PUT", "/api/pipelines/"+p.ID, p, 200, nil)
	var preview struct {
		Nodes []struct {
			NodeID     string
			Unresolved []string
			Sections   map[string]json.RawMessage
		}
		Errors []string
	}
	call("POST", "/api/pipelines/"+p.ID+"/preview-context", map[string]any{"pipeline": p, "repositoryId": repo.ID}, 200, &preview)
	if len(preview.Errors) > 0 || len(preview.Nodes) != 2 || len(preview.Nodes[1].Unresolved) < 2 {
		t.Fatalf("preview fabricated runtime inputs: %+v", preview)
	}
	var started model.Run
	call("POST", "/api/runs", map[string]any{"pipelineId": p.ID, "repositoryId": repo.ID, "branch": "main"}, 201, &started)
	parent := waitRun(t, engine, started.ID)
	if parent.Status != "success" {
		t.Fatalf("run failed: %+v", parent)
	}
	reader := parent.Nodes["reader"]
	if reader.PreparedRequest == nil || !strings.Contains(reader.Outputs["stdout"], "# Report") || !strings.Contains(string(reader.InputJSON), manual.ID) {
		t.Fatalf("actual input/request missing: %+v", reader)
	}
	if len(parent.Nodes["writer"].ArtifactVersions) != 1 {
		t.Fatal("publication missing")
	}
	ref := parent.Nodes["writer"].ArtifactVersions[0]
	var published model.ArtifactVersion
	call("GET", "/api/artifacts/"+ref.ArtifactID+"/versions/"+ref.VersionID, nil, 200, &published)
	if published.Content != p.Nodes[0].Text || published.Origin.AttemptID != parent.Nodes["writer"].AttemptID {
		t.Fatalf("wrong provenance/content: %+v", published)
	}
	for _, path := range []string{"/api/runs?view=summary", "/api/bootstrap?runView=summary"} {
		response := requestAPI(t, handler, "GET", path, nil)
		var values []map[string]json.RawMessage
		if strings.Contains(path, "bootstrap") {
			var payload struct{ Runs []map[string]json.RawMessage }
			_ = json.Unmarshal(response.Body.Bytes(), &payload)
			values = payload.Runs
		} else {
			_ = json.Unmarshal(response.Body.Bytes(), &values)
		}
		if response.Code != 200 || len(values) != 1 {
			t.Fatal(response.Body.String())
		}
		for _, key := range []string{"snapshot", "nodes", "attempts", "projectContext", "diff", "executorConfigs"} {
			if _, ok := values[0][key]; ok {
				t.Fatalf("summary leaked %s", key)
			}
		}
	}

	input := `{"large":9007199254740993,"exponent":1e400,"text":"{{literal}}"}`
	// A literal JSON value without a template token is valid for this node.
	input = strings.ReplaceAll(input, "{{literal}}", "literal")
	req := model.ContinuationRequest{CheckpointID: reader.InputCheckpointID, StartNodeID: "reader", Overrides: model.ContinuationOverrides{Nodes: map[string]model.NodeOverride{"reader": {InputJSON: &input}}}}
	var continuation model.ContinuationPreview
	call("POST", "/api/runs/"+parent.ID+"/continuation-preview", req, 200, &continuation)
	if len(continuation.Errors) > 0 || !reflect.DeepEqual(continuation.ReusedNodeIDs, []string{"writer"}) {
		t.Fatalf("bad preview: %+v", continuation)
	}
	req.PreviewHash, req.RequestID = continuation.Hash, "repeat-request"
	var child model.Run
	call("POST", "/api/runs/"+parent.ID+"/continue", req, 201, &child)
	child = waitRun(t, engine, child.ID)
	if child.Status != "success" || child.ParentRunID != parent.ID || !strings.Contains(child.Nodes["reader"].Outputs["stdout"], "9007199254740993") {
		t.Fatalf("bad child: %+v", child)
	}
	var repeated model.Run
	call("POST", "/api/runs/"+parent.ID+"/continue", req, 201, &repeated)
	if repeated.ID != child.ID {
		t.Fatal("idempotency created duplicate child")
	}
	var comparison struct {
		Changes []struct {
			Kind, Path  string
			Left, Right json.RawMessage
		}
	}
	call("GET", "/api/runs/compare?left="+parent.ID+"&right="+child.ID, nil, 200, &comparison)
	if len(comparison.Changes) == 0 {
		t.Fatal("comparison lost overrides")
	}
	var full map[string]json.RawMessage
	call("GET", "/api/runs/"+child.ID, nil, 200, &full)
	if !strings.Contains(string(full["nodes"]), `preparedRequestText`) || !strings.Contains(string(full["nodes"]), `9007199254740993`) {
		t.Fatal("exact request text missing")
	}
	after, err := store.Run(parent.ID)
	if err != nil || !reflect.DeepEqual(parent, after) {
		t.Fatalf("continuation changed parent: %v", err)
	}
}

func TestHTTPNewRouteErrorsAndAssetWiring(t *testing.T) {
	engine, store, _, _ := httpFixture(t)
	handler := NewServer(store, engine, nil, t.TempDir())
	for _, endpoint := range []struct {
		method, path string
		body         any
		status       int
	}{
		{"GET", "/api/runs/compare?left=missing&right=other", nil, http.StatusNotFound},
		{"GET", "/api/runs/compare", nil, http.StatusBadRequest},
		{"POST", "/api/runs/missing/pause", nil, http.StatusNotFound},
		{"POST", "/api/runs/missing/continuation-preview", model.ContinuationRequest{}, http.StatusNotFound},
		{"GET", "/api/repositories/missing/project-context", nil, http.StatusNotFound},
		{"GET", "/api/artifacts/missing/versions/other", nil, http.StatusNotFound},
	} {
		result := requestAPI(t, handler, endpoint.method, endpoint.path, endpoint.body)
		if result.Code != endpoint.status {
			t.Fatalf("%s: %d %s", endpoint.path, result.Code, result.Body.String())
		}
	}
}
