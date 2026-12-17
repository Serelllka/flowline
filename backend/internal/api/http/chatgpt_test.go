package httpapi

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"flowline/internal/model"
)

func TestHTTPChatGPTProfileAndModes(t *testing.T) {
	engine, store, repo, p := httpFixture(t)
	handler := NewServer(store, engine, nil, t.TempDir())
	profile := map[string]string{"id": "subscription", "kind": "chatgpt", "name": "ChatGPT"}
	save := func(want int) {
		t.Helper()
		res := requestAPI(t, handler, "POST", "/api/executors", map[string]any{"configs": []any{profile}})
		if res.Code != want || strings.Contains(res.Body.String(), "private-value") {
			t.Fatalf("profile status %d, want %d", res.Code, want)
		}
	}
	for _, key := range []string{"command", "baseUrl", "apiKeyEnv", "model", "access_token", "refresh_token"} {
		profile[key] = "private-value"
		save(http.StatusBadRequest)
		delete(profile, key)
	}
	save(http.StatusOK)

	status := requestAPI(t, handler, "GET", "/api/chatgpt/status", nil)
	if status.Code != http.StatusOK || !strings.Contains(status.Body.String(), `"connected":false`) || strings.Contains(status.Body.String(), "token") {
		t.Fatal("unexpected OAuth status")
	}
	if res := requestAPI(t, handler, "GET", "/api/chatgpt/models", nil); res.Code != http.StatusBadGateway {
		t.Fatal("unconnected account exposed models", res.Code)
	}
	for _, path := range []string{"/api/chatgpt/connect", "/api/chatgpt/disconnect"} {
		res := requestAPI(t, handler, "POST", path, map[string]string{"access_token": "private-value"})
		if res.Code != http.StatusBadRequest || strings.Contains(res.Body.String(), "private-value") {
			t.Fatal("unexpected authorization input accepted or reflected", path)
		}
	}

	n := processNode("task", "Task", "result")
	n.Type = "ai"
	n.Executor = "subscription"
	p.Nodes = []model.Node{n}
	path := "/api/pipelines/" + p.ID
	res := requestAPI(t, handler, "POST", path+"/validate", p)
	if res.Code != 200 || !strings.Contains(res.Body.String(), "выберите режим") {
		t.Fatal("missing ChatGPT mode accepted", res.Body.String())
	}
	p.Nodes[0].ChatGPTMode = "invalid"
	p.Nodes[0].ChatGPTModel = "gpt-example"
	if res := requestAPI(t, handler, "PUT", path, p); res.Code != http.StatusBadRequest {
		t.Fatal("invalid mode accepted", res.Code)
	}
	for _, mode := range []string{"model", "agent"} {
		p.Nodes[0].ChatGPTMode = mode
		res := requestAPI(t, handler, "PUT", path, p)
		if res.Code != http.StatusOK {
			t.Fatal(res.Code, res.Body.String())
		}
		payload := templatePayload()
		payload["executor"] = "subscription"
		payload["chatgptMode"] = mode
		payload["chatgptModel"] = "gpt-example"
		if res := requestAPI(t, handler, "PUT", "/api/templates/developer", payload); res.Code != http.StatusOK {
			t.Fatal(res.Code, res.Body.String())
		}
		var bootstrap struct {
			Templates []model.BlockTemplate
			Pipelines []model.Pipeline
		}
		res = requestAPI(t, handler, "GET", "/api/bootstrap", nil)
		if err := json.Unmarshal(res.Body.Bytes(), &bootstrap); err != nil || len(bootstrap.Templates) != 1 || len(bootstrap.Pipelines) != 1 || len(bootstrap.Pipelines[0].Nodes) != 1 {
			t.Fatal("missing saved graph or template", err)
		}
		saved, template := bootstrap.Pipelines[0].Nodes[0], bootstrap.Templates[0]
		if saved.ChatGPTMode != mode || template.ChatGPTMode != mode || saved.ChatGPTModel != "gpt-example" || template.ChatGPTModel != "gpt-example" {
			t.Fatal("mode or model lost", mode)
		}
		res = requestAPI(t, handler, "POST", "/api/runs", map[string]any{"pipelineId": p.ID, "repositoryId": repo.ID, "branch": "main"})
		if res.Code != http.StatusBadRequest || !strings.Contains(res.Body.String(), "Подключите ChatGPT") {
			t.Fatal("disconnected account not blocked at preflight", res.Code, res.Body.String())
		}
	}
}
