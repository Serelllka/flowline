package httpapi

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"testing"

	"flowline/internal/model"
)

func TestHTTPPipelinePreconditions(t *testing.T) {
	engine, store, _, draft := httpFixture(t)
	handler := NewServer(store, engine, nil, t.TempDir())
	path := "/api/pipelines/" + draft.ID

	bootstrap := requestAPI(t, handler, "GET", "/api/bootstrap?runView=summary", nil)
	if !bytes.Contains(bootstrap.Body.Bytes(), []byte(`"pipelinePreconditions":true`)) {
		t.Fatal(bootstrap.Body.String())
	}
	if resp := requestAPI(t, handler, "GET", path, nil); resp.Code != 404 {
		t.Fatal(resp.Code)
	}

	put := func(want int, headers ...string) string {
		t.Helper()
		body, err := json.Marshal(draft)
		if err != nil {
			t.Fatal(err)
		}

		req := httptest.NewRequest("PUT", "http://127.0.0.1:4173"+path, bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Flowline-Request", "1")
		for i := 0; i < len(headers); i += 2 {
			req.Header.Add(headers[i], headers[i+1])
		}

		resp := httptest.NewRecorder()
		handler.ServeHTTP(resp, req)
		if resp.Code != want {
			t.Fatalf("headers %q: %d %s", headers, resp.Code, resp.Body)
		}
		if want != http.StatusOK {
			return ""
		}

		var saved model.Pipeline
		if err := json.Unmarshal(resp.Body.Bytes(), &saved); err != nil || saved.UpdatedAt == "" || resp.Header().Get("ETag") != strconv.Quote(saved.UpdatedAt) {
			t.Fatal(resp.Body.String(), err)
		}

		return resp.Header().Get("ETag")
	}

	draft.UpdatedAt = "client-controlled"
	put(412, "If-Match", `"missing"`)
	first := put(200, "If-None-Match", "*")
	if first == strconv.Quote(draft.UpdatedAt) {
		t.Fatal("server accepted client version")
	}

	draft.Name = "changed"
	put(412, "If-None-Match", "*")
	put(400, "If-Match", first, "If-None-Match", "*")
	put(400, "If-Match", first, "If-Match", first)
	put(400, "If-Match", "")
	put(400, "If-Match", "*")
	put(400, "If-Match", "W/"+first)
	put(400, "If-None-Match", first)

	next := put(200, "If-Match", first)

	draft.Name = "UI"
	latest := put(200)
	if next == first || latest == next {
		t.Fatal("write did not advance version")
	}

	draft.Name = "stale"
	put(412, "If-Match", next)
	resp := requestAPI(t, handler, "GET", path, nil)
	var got model.Pipeline
	if resp.Code != 200 || json.Unmarshal(resp.Body.Bytes(), &got) != nil || got.Name != "UI" || strconv.Quote(got.UpdatedAt) != latest || resp.Header().Get("ETag") != latest {
		t.Fatal(resp.Code, resp.Body.String())
	}
}

func TestHTTPStartRequiresReviewedVersion(t *testing.T) {
	engine, store, repo, draft := httpFixture(t)
	handler := NewServer(store, engine, nil, t.TempDir())
	draft.Nodes = []model.Node{processNode("step", "printf actual", "result")}
	draft.UpdatedAt = "2026-01-01T00:00:00Z"
	if err := store.SavePipeline(draft); err != nil {
		t.Fatal(err)
	}

	resp := requestAPI(t, handler, "GET", "/api/bootstrap?pipelineView=summary&runView=summary", nil)
	var summary struct {
		Templates json.RawMessage     `json:"templates"`
		Pipelines []map[string]string `json:"pipelines"`
	}
	if err := json.Unmarshal(resp.Body.Bytes(), &summary); err != nil {
		t.Fatal(err)
	}
	if len(summary.Templates) > 0 || len(summary.Pipelines) != 1 || len(summary.Pipelines[0]) != 4 || summary.Pipelines[0]["updatedAt"] != draft.UpdatedAt {
		t.Fatal(resp.Body.String())
	}

	input := map[string]any{"pipelineId": draft.ID, "repositoryId": repo.ID, "branch": "main", "expectedUpdatedAt": "old"}
	resp = requestAPI(t, handler, "POST", "/api/runs", input)
	if resp.Code != 412 {
		t.Fatal(resp.Code, resp.Body.String())
	}
	if runs, err := engine.Runs(); err != nil || len(runs) != 0 {
		t.Fatal("stale run created", err)
	}

	input["expectedUpdatedAt"] = draft.UpdatedAt
	resp = requestAPI(t, handler, "POST", "/api/runs", input)
	var started model.Run
	if resp.Code != 201 || json.Unmarshal(resp.Body.Bytes(), &started) != nil || started.Snapshot.UpdatedAt != draft.UpdatedAt {
		t.Fatal(resp.Code, resp.Body.String())
	}
	if got := waitRun(t, engine, started.ID); got.Status != "success" {
		t.Fatal(got.Status)
	}
}

func TestHTTPPipelineSummaryExposesOnlyExecutorMetadata(t *testing.T) {
	engine, store, _, _ := httpFixture(t)
	handler := NewServer(store, engine, nil, t.TempDir())
	config := model.ExecutorConfig{ID: "local", Name: "Local", Kind: "codex", Model: "my-model", Command: "/unavailable/private/command"}
	if err := engine.InitializeExecutors([]model.ExecutorConfig{config}); err != nil {
		t.Fatal(err)
	}

	resp := requestAPI(t, handler, "GET", "/api/bootstrap?pipelineView=summary&runView=summary", nil)
	var summary struct {
		Executors []model.ExecutorInfo `json:"executors"`
	}
	if err := json.Unmarshal(resp.Body.Bytes(), &summary); err != nil || len(summary.Executors) != 1 {
		t.Fatal(err, resp.Body.String())
	}

	info := summary.Executors[0]
	if info.Kind != config.Kind || info.Model != config.Model || info.Available || bytes.Contains(resp.Body.Bytes(), []byte(config.Command)) {
		t.Fatal(resp.Body.String())
	}
}
