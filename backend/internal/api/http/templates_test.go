package httpapi

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"flowline/internal/model"
)

func templatePayload() map[string]any {
	return map[string]any{"id": "developer", "name": "Разработчик", "type": "ai", "executor": "missing-profile", "prompt": "Измени {{changes}}", "outputs": []map[string]string{{"name": "result"}}}
}

func TestHTTPTemplateLibraryCRUDAndBootstrap(t *testing.T) {
	engine, store, _, _ := httpFixture(t)
	handler := NewServer(store, engine, nil, t.TempDir())
	response := requestAPI(t, handler, "GET", "/api/templates", nil)
	if response.Code != 200 || strings.TrimSpace(response.Body.String()) != "[]" {
		t.Fatalf("empty templates: %d %s", response.Code, response.Body.String())
	}

	payload := templatePayload()
	payload["command"] = "unused"
	response = requestAPI(t, handler, "PUT", "/api/templates/developer", payload)
	var saved model.BlockTemplate
	if response.Code != 200 || json.Unmarshal(response.Body.Bytes(), &saved) != nil || saved.InputJSON == nil || *saved.InputJSON != "{}" || saved.UpdatedAt == "" || saved.Command != "" {
		t.Fatalf("save/defaults: %d %s", response.Code, response.Body.String())
	}

	input := `{"big":9007199254740993,"task":"{{later.result}}"}`
	payload["inputJson"] = input
	payload["name"] = "Обновлённый"
	response = requestAPI(t, handler, "PUT", "/api/templates/developer", payload)
	if response.Code != 200 || json.Unmarshal(response.Body.Bytes(), &saved) != nil || *saved.InputJSON != input {
		t.Fatalf("update/precision: %d %s", response.Code, response.Body.String())
	}

	response = requestAPI(t, handler, "GET", "/api/bootstrap", nil)
	var bootstrap struct {
		Templates []model.BlockTemplate `json:"templates"`
	}
	if response.Code != 200 || json.Unmarshal(response.Body.Bytes(), &bootstrap) != nil || len(bootstrap.Templates) != 1 || bootstrap.Templates[0].Name != "Обновлённый" {
		t.Fatalf("bootstrap: %d %s", response.Code, response.Body.String())
	}

	payload["type"], payload["command"] = "cmd", "printf 'hello' | cat"
	payload["outputs"] = []map[string]string{{"name": "stdout"}}
	response = requestAPI(t, handler, "PUT", "/api/templates/developer", payload)
	if response.Code != 200 || json.Unmarshal(response.Body.Bytes(), &saved) != nil {
		t.Fatalf("CMD save: %d %s", response.Code, response.Body.String())
	}

	// Decode into a fresh value because omitted JSON fields preserve old Go values.
	var command model.BlockTemplate
	if err := json.Unmarshal(response.Body.Bytes(), &command); err != nil || command.Executor != "" || command.Prompt != "" || command.Outputs[0].Source != "stdout" {
		t.Fatalf("CMD normalization: %+v %v", command, err)
	}

	response = requestAPI(t, handler, "DELETE", "/api/templates/developer", nil)
	if response.Code != 200 || strings.TrimSpace(response.Body.String()) != `{"deleted":true}` {
		t.Fatalf("delete: %d %s", response.Code, response.Body.String())
	}

	if response = requestAPI(t, handler, "DELETE", "/api/templates/developer", nil); response.Code != 404 {
		t.Fatalf("missing delete: %d %s", response.Code, response.Body.String())
	}

	response = requestAPI(t, handler, "GET", "/api/bootstrap", nil)
	if response.Code != 200 || json.Unmarshal(response.Body.Bytes(), &bootstrap) != nil || bootstrap.Templates == nil || len(bootstrap.Templates) != 0 {
		t.Fatalf("empty bootstrap templates: %d %s", response.Code, response.Body.String())
	}
}

func TestHTTPTemplatesRejectInvalidPayloads(t *testing.T) {
	engine, store, _, _ := httpFixture(t)
	handler := NewServer(store, engine, nil, t.TempDir())
	for _, scenario := range []struct {
		name, key string
		value     any
	}{
		{"mismatched ID", "id", "other"},
		{"unknown type", "type", "publication"},
		{"blank prompt", "prompt", " "},
		{"null JSON", "inputJson", nil},
		{"empty JSON", "inputJson", ""},
		{"array JSON", "inputJson", "[]"},
		{"nonstring JSON", "inputJson", map[string]any{}},
		{"position", "x", 42},
		{"graph bindings", "inputs", []any{}},
		{"output IDs", "outputs", []map[string]string{{"id": "output-id", "name": "result"}}},
		{"empty outputs", "outputs", []any{}},
	} {
		t.Run(scenario.name, func(t *testing.T) {
			payload := templatePayload()
			payload[scenario.key] = scenario.value
			response := requestAPI(t, handler, "PUT", "/api/templates/developer", payload)
			if response.Code != 400 {
				t.Fatalf("invalid template accepted: %d %s", response.Code, response.Body.String())
			}
		})
	}

	templates, err := store.Templates()
	if err != nil || len(templates) != 0 {
		t.Fatalf("invalid requests persisted templates: %+v %v", templates, err)
	}
}

func TestHTTPTemplatesEnforceLocalOnlyBoundary(t *testing.T) {
	engine, store, _, _ := httpFixture(t)
	handler := NewServer(store, engine, nil, t.TempDir())
	for _, method := range []string{"GET", "PUT", "DELETE"} {
		request := httptest.NewRequest(method, "http://evil.example/api/templates/developer", strings.NewReader(`{}`))
		request.Header.Set("Content-Type", "application/json")
		request.Header.Set("X-Flowline-Request", "1")
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, request)
		if response.Code != http.StatusForbidden {
			t.Fatalf("%s DNS rebinding accepted: %d", method, response.Code)
		}
	}

	for _, method := range []string{"PUT", "DELETE"} {
		request := httptest.NewRequest(method, "http://127.0.0.1:4173/api/templates/developer", strings.NewReader(`{}`))
		request.Header.Set("Content-Type", "application/json")
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, request)
		if response.Code != http.StatusForbidden {
			t.Fatalf("%s without mutation header accepted: %d", method, response.Code)
		}
	}
}
