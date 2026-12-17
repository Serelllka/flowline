package httpapi

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"flowline/internal/model"
	"flowline/internal/repository/settings"
	"flowline/internal/service/run"
)

func TestHTTPExecutorSettingsPersistAndRejectInvalidUpdates(t *testing.T) {
	_, store, _, _ := httpFixture(t)
	data := t.TempDir()
	settingsPath := filepath.Join(data, "settings.json")
	initial := `{"listen":"127.0.0.1:5000","dataDir":"custom-data","frontendDir":"custom-ui","executors":[]}`
	if err := os.WriteFile(settingsPath, []byte(initial), 0600); err != nil {
		t.Fatal(err)
	}

	engine := run.NewEngine(store, data, settingsPath, nil, nil)
	t.Cleanup(engine.Close)
	handler := NewServer(store, engine, nil, t.TempDir())
	for _, method := range []string{http.MethodGet, http.MethodPost, http.MethodGet} {
		response := requestAPI(t, handler, method, "/api/executors", map[string]any{"configs": []model.ExecutorConfig{}})
		var payload struct {
			Configs   []model.ExecutorConfig `json:"configs"`
			Executors []model.ExecutorInfo   `json:"executors"`
		}
		if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &payload) != nil || payload.Configs == nil || payload.Executors == nil || len(payload.Configs) != 0 || len(payload.Executors) != 0 {
			t.Fatalf("%s executor settings: %d %s", method, response.Code, response.Body.String())
		}
	}

	config, err := settings.Load(settingsPath)
	if err != nil || config.Listen != "127.0.0.1:5000" || config.DataDir != "custom-data" || config.FrontendDir != "custom-ui" || config.Executors == nil || len(config.Executors) != 0 {
		t.Fatalf("settings persistence: %+v %v", config, err)
	}
	before, err := os.ReadFile(settingsPath)
	if err != nil {
		t.Fatal(err)
	}

	response := requestAPI(t, handler, http.MethodPost, "/api/executors", map[string]any{"configs": []model.ExecutorConfig{{ID: "invalid", Name: "Invalid", Kind: "unknown"}}})
	if response.Code != http.StatusBadRequest {
		t.Fatalf("invalid executor accepted: %d %s", response.Code, response.Body.String())
	}
	after, err := os.ReadFile(settingsPath)
	if err != nil || string(before) != string(after) || len(engine.ExecutorConfigs()) != 0 || len(engine.ExecutorInfos()) != 0 {
		t.Fatalf("invalid request changed executor settings: %v", err)
	}
}

func TestHTTPPipelineValidationReturnsIssuesWithoutSaving(t *testing.T) {
	engine, store, _, pipeline := httpFixture(t)
	handler := NewServer(store, engine, nil, t.TempDir())
	pipeline.Nodes = []model.Node{processNode("develop", "Implement changes", "changes")}

	for _, valid := range []bool{true, false} {
		candidate := pipeline
		if !valid {
			candidate.Edges = []model.Edge{{From: "develop", To: "develop"}}
		}
		response := requestAPI(t, handler, http.MethodPost, "/api/pipelines/"+pipeline.ID+"/validate", candidate)
		var payload struct {
			Errors []string `json:"errors"`
		}
		if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &payload) != nil || payload.Errors == nil || (len(payload.Errors) == 0) != valid {
			t.Fatalf("validation valid=%t: %d %s", valid, response.Code, response.Body.String())
		}
	}

	pipelines, err := store.Pipelines()
	if err != nil || len(pipelines) != 0 {
		t.Fatalf("validation persisted a draft: %+v %v", pipelines, err)
	}
}

func TestHTTPRenameOutputRewritesDraftAndPreservesStoredPipeline(t *testing.T) {
	engine, store, _, pipeline := httpFixture(t)
	pipeline.Nodes = []model.Node{
		processNode("develop", "Implement changes", "changes"),
		processNode("review", "Review {{changes}} / {{develop.changes}} / {{patch}}", "review"),
	}
	pipeline.Edges = []model.Edge{{From: "develop", To: "review"}}
	pipeline.Nodes[1].Inputs = map[string]model.Source{"patch": {NodeID: "develop", OutputID: "out-develop"}}
	input := `{"patch":"{{changes}}","alias":"{{patch}}"}`
	pipeline.Nodes[1].InputJSON = &input
	if err := store.SavePipeline(pipeline); err != nil {
		t.Fatal(err)
	}
	before, err := store.Pipeline(pipeline.ID)
	if err != nil {
		t.Fatal(err)
	}
	handler := NewServer(store, engine, nil, t.TempDir())
	request := map[string]any{"pipeline": pipeline, "nodeId": "develop", "outputId": "out-develop", "name": "diff"}

	response := requestAPI(t, handler, http.MethodPost, "/api/pipelines/"+pipeline.ID+"/rename-output", request)
	var renamed model.Pipeline
	if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &renamed) != nil || len(renamed.Nodes) != 2 {
		t.Fatalf("rename failed: %d %s", response.Code, response.Body.String())
	}
	if renamed.Nodes[0].Outputs[0] != (model.Output{ID: "out-develop", Name: "diff"}) || renamed.Nodes[1].Prompt != "Review {{diff}} / {{develop.diff}} / {{patch}}" || !reflect.DeepEqual(renamed.Nodes[1].Inputs, pipeline.Nodes[1].Inputs) {
		t.Fatalf("rename lost stable IDs or references: %+v", renamed)
	}
	var renamedInput map[string]string
	if renamed.Nodes[1].InputJSON == nil || json.Unmarshal([]byte(*renamed.Nodes[1].InputJSON), &renamedInput) != nil || !reflect.DeepEqual(renamedInput, map[string]string{"patch": "{{diff}}", "alias": "{{patch}}"}) {
		t.Fatalf("rename lost JSON references: %+v", renamedInput)
	}

	request["outputId"] = "missing"
	response = requestAPI(t, handler, http.MethodPost, "/api/pipelines/"+pipeline.ID+"/rename-output", request)
	if response.Code != http.StatusBadRequest {
		t.Fatalf("missing output accepted: %d %s", response.Code, response.Body.String())
	}
	after, err := store.Pipeline(pipeline.ID)
	if err != nil || !reflect.DeepEqual(before, after) {
		t.Fatalf("rename endpoint changed stored pipeline: %+v %v", after, err)
	}
}

func TestHTTPMissingResourcesReturnJSONNotFound(t *testing.T) {
	engine, store, _, _ := httpFixture(t)
	handler := NewServer(store, engine, nil, t.TempDir())
	for _, endpoint := range []struct{ method, path string }{
		{http.MethodGet, "/api/runs/missing"},
		{http.MethodPost, "/api/runs/missing/cancel"},
		{http.MethodGet, "/api/repositories/missing/context"},
	} {
		t.Run(endpoint.method+endpoint.path, func(t *testing.T) {
			response := requestAPI(t, handler, endpoint.method, endpoint.path, nil)
			var payload struct {
				Error string `json:"error"`
			}
			if response.Code != http.StatusNotFound || json.Unmarshal(response.Body.Bytes(), &payload) != nil || payload.Error == "" || response.Header().Get("Content-Type") != "application/json; charset=utf-8" {
				t.Fatalf("missing resource response: %d %s", response.Code, response.Body.String())
			}
		})
	}
}

func TestHTTPStrictJSONBoundaryRejectsMalformedAndOversizedRequests(t *testing.T) {
	engine, store, _, _ := httpFixture(t)
	handler := NewServer(store, engine, nil, t.TempDir())
	for _, scenario := range []struct{ name, body string }{
		{"malformed", `{"name":`},
		{"unknown field", `{"unknown":true}`},
		{"trailing object", `{} {}`},
		{"oversized body", `{"name":"` + strings.Repeat("x", 2<<20) + `"}`},
	} {
		t.Run(scenario.name, func(t *testing.T) {
			request := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:4173/api/pipelines/draft/validate", strings.NewReader(scenario.body))
			request.Header.Set("Content-Type", "application/json")
			request.Header.Set("X-Flowline-Request", "1")
			response := httptest.NewRecorder()
			handler.ServeHTTP(response, request)

			var payload struct {
				Error string `json:"error"`
			}
			want := http.StatusBadRequest
			if scenario.name == "oversized body" {
				want = http.StatusRequestEntityTooLarge
			}
			if response.Code != want || json.Unmarshal(response.Body.Bytes(), &payload) != nil || payload.Error == "" {
				t.Fatalf("invalid request accepted: %d %s", response.Code, response.Body.String())
			}
		})
	}
}
