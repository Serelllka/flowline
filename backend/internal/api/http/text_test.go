package httpapi

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"flowline/internal/model"
)

func TestHTTPTextTemplateAndBoundPromptRun(t *testing.T) {
	engine, store, repo, p := httpFixture(t)
	handler := NewServer(store, engine, nil, t.TempDir())
	literal := "printf '%s' '{{literal}}'"
	payload := map[string]any{"id": "instructions", "name": "Instructions", "type": "text", "text": literal, "outputs": []map[string]string{{"name": "text"}}}
	response := requestAPI(t, handler, "PUT", "/api/templates/instructions", payload)
	var template model.BlockTemplate
	if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &template) != nil || template.Text != literal || template.Type != "text" {
		t.Fatalf("Text template failed: %d %s", response.Code, response.Body.String())
	}

	text := model.Node{ID: "text", Type: "text", Name: "Instructions", Text: literal, Outputs: []model.Output{{ID: "text-out", Name: "text"}}}
	ai := processNode("ai", "{{unused-malformed", "result")
	ai.PromptSource = &model.Source{NodeID: text.ID, OutputID: text.Outputs[0].ID}
	p.Nodes, p.Edges = []model.Node{text, ai}, []model.Edge{{From: text.ID, To: ai.ID}}
	response = requestAPI(t, handler, "PUT", "/api/pipelines/"+p.ID, p)
	if response.Code != http.StatusOK {
		t.Fatalf("Text/binding rejected by strict decoder: %d %s", response.Code, response.Body.String())
	}
	response = requestAPI(t, handler, "POST", "/api/pipelines/"+p.ID+"/validate", p)
	if response.Code != http.StatusOK || strings.TrimSpace(response.Body.String()) != `{"errors":[]}` {
		t.Fatalf("Text/binding validation failed: %d %s", response.Code, response.Body.String())
	}

	response = requestAPI(t, handler, "GET", "/api/bootstrap", nil)
	var bootstrap struct {
		Pipelines []model.Pipeline      `json:"pipelines"`
		Templates []model.BlockTemplate `json:"templates"`
	}
	if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &bootstrap) != nil || len(bootstrap.Pipelines) != 1 || len(bootstrap.Templates) != 1 || bootstrap.Templates[0].Text != literal {
		t.Fatalf("bootstrap lost Text template: %s", response.Body.String())
	}
	loaded := bootstrap.Pipelines[0]
	if loaded.Nodes[0].Text != literal || loaded.Nodes[1].PromptSource == nil || *loaded.Nodes[1].PromptSource != *ai.PromptSource {
		t.Fatalf("bootstrap lost text/binding: %+v", loaded)
	}

	response = requestAPI(t, handler, "POST", "/api/runs", map[string]any{"pipelineId": p.ID, "repositoryId": repo.ID, "branch": "main"})
	var started model.Run
	if response.Code != http.StatusCreated || json.Unmarshal(response.Body.Bytes(), &started) != nil {
		t.Fatalf("Text prompt run did not start: %d %s", response.Code, response.Body.String())
	}
	result := waitRun(t, engine, started.ID)
	if result.Status != "success" || result.Nodes["text"].Outputs["text"] != literal || result.Nodes["ai"].Prompt != literal || result.Nodes["ai"].Outputs["result"] != "{{literal}}" {
		t.Fatalf("bound prompt did not reach real executor: %+v", result)
	}

	response = requestAPI(t, handler, "GET", "/api/runs/"+result.ID, nil)
	var historical model.Run
	if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &historical) != nil || historical.Snapshot.Nodes[0].Text != literal || historical.Snapshot.Nodes[1].PromptSource == nil || historical.Nodes["ai"].Prompt != literal {
		t.Fatalf("run history lost actual prompt or binding: %s", response.Body.String())
	}

	payload["promptSource"] = ai.PromptSource
	if response = requestAPI(t, handler, "PUT", "/api/templates/instructions", payload); response.Code != http.StatusBadRequest {
		t.Fatalf("template accepted graph-specific binding: %d %s", response.Code, response.Body.String())
	}
}
