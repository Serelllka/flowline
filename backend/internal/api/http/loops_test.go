package httpapi

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"flowline/internal/model"
)

func TestHTTPLoopSaveExecuteAndImmutableAttempts(t *testing.T) {
	engine, store, repo, p := httpFixture(t)
	handler := NewServer(store, engine, nil, t.TempDir())
	input := `{"feedback":"{{loop_feedback}}","large":9007199254740993}`
	p.Nodes = []model.Node{
		{ID: "dev", Type: "cmd", Name: "Developer", InputJSON: &input, Command: "cat > input.json; n=$(cat count.txt 2>/dev/null || printf 0); printf '%s' $((n+1)) > count.txt; printf changed", Outputs: []model.Output{{ID: "changes-id", Name: "changes", Source: "stdout"}}},
		{ID: "check", Type: "cmd", Name: "Tester", Command: "if [ \"$(cat count.txt)\" -lt 2 ]; then printf REWORK; else printf OK; fi; printf 'Run the next attempt' >&2", Outputs: []model.Output{{ID: "verdict-id", Name: "verdict", Source: "stdout"}, {ID: "feedback-id", Name: "feedback", Source: "stderr"}}},
	}
	p.Edges = []model.Edge{{From: "dev", To: "check"}}
	p.Loop = &model.LoopConfig{StartNodeID: "dev", EndNodeID: "check", VerdictOutputID: "verdict-id", FeedbackOutputID: "feedback-id", MaxIterations: 3}

	response := requestAPI(t, handler, "PUT", "/api/pipelines/"+p.ID, p)
	if response.Code != http.StatusOK {
		t.Fatalf("strict save rejected loop: %d %s", response.Code, response.Body.String())
	}

	response = requestAPI(t, handler, "POST", "/api/pipelines/"+p.ID+"/validate", p)
	if response.Code != http.StatusOK || strings.TrimSpace(response.Body.String()) != `{"errors":[]}` {
		t.Fatalf("loop validation failed: %d %s", response.Code, response.Body.String())
	}

	response = requestAPI(t, handler, "POST", "/api/runs", map[string]any{"pipelineId": p.ID, "repositoryId": repo.ID, "branch": "main"})
	var started model.Run
	if response.Code != http.StatusCreated || json.Unmarshal(response.Body.Bytes(), &started) != nil {
		t.Fatalf("loop did not start: %d %s", response.Code, response.Body.String())
	}

	result := waitRun(t, engine, started.ID)
	if result.Status != "success" || result.Iteration != 2 || result.Nodes["check"].Outputs["verdict"] != "OK" || len(result.Attempts["dev"]) != 1 {
		t.Fatalf("loop did not finish its second attempt: %+v", result)
	}

	p.Loop.MaxIterations = 1
	response = requestAPI(t, handler, "PUT", "/api/pipelines/"+p.ID, p)
	if response.Code != http.StatusOK {
		t.Fatal(response.Body.String())
	}

	response = requestAPI(t, handler, "GET", "/api/runs/"+result.ID, nil)
	var history struct {
		Snapshot model.Pipeline
		Nodes    map[string]struct{ InputJSONText string }
		Attempts map[string][]struct {
			Iteration     int
			InputJSONText string
			Outputs       map[string]string
		}
	}
	if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &history) != nil {
		t.Fatalf("loop history unavailable: %s", response.Body.String())
	}

	if history.Snapshot.Loop.MaxIterations != 3 || len(history.Attempts["dev"]) != 1 || history.Attempts["dev"][0].Iteration != 1 || history.Attempts["check"][0].Outputs["verdict"] != "REWORK" {
		t.Fatalf("attempts or immutable loop changed: %s", response.Body.String())
	}

	if !strings.Contains(history.Attempts["dev"][0].InputJSONText, "9007199254740993") || !strings.Contains(history.Nodes["dev"].InputJSONText, "Run the next attempt") {
		t.Fatal("exact historical input or current feedback missing")
	}
}
