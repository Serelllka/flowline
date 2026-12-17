package httpapi

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"flowline/internal/model"
)

func TestHTTPConditionRoutesBooleanInputAndJoinsBranches(t *testing.T) {
	for _, value := range []bool{true, false} {
		t.Run(fmt.Sprint(value), func(t *testing.T) {
			engine, store, repo, p := httpFixture(t)
			handler := NewServer(store, engine, nil, t.TempDir())
			input := "{{source.result}}"
			selected, skipped := "yes", "no"
			if !value {
				selected, skipped = skipped, selected
			}

			p.Nodes = []model.Node{
				processNode("join", fmt.Sprintf("test -f %s.txt; test ! -f %s.txt; printf joined", selected, skipped), "result"),
				processNode("yes", "printf yes > yes.txt; printf yes", "result"),
				processNode("no", "printf no > no.txt; printf no", "result"),
				{ID: "condition", Type: "condition", Name: "Условие", InputJSON: &input, MaxIterations: 3, Outputs: []model.Output{{ID: "yes-out", Name: "yes"}, {ID: "no-out", Name: "no"}}},
				{ID: "source", Type: "text", Name: "JSON", Text: fmt.Sprintf(`{"result":%t}`, value), Outputs: []model.Output{{ID: "json-out", Name: "result"}}},
			}
			p.Edges = []model.Edge{
				{From: "source", To: "condition"},
				{From: "condition", To: "yes", Branch: "yes"},
				{From: "condition", To: "no", Branch: "no"},
				{From: "yes", To: "join"},
				{From: "no", To: "join"},
			}

			response := requestAPI(t, handler, "PUT", "/api/pipelines/"+p.ID, p)
			if response.Code != http.StatusOK {
				t.Fatalf("condition save: %d %s", response.Code, response.Body.String())
			}

			response = requestAPI(t, handler, "POST", "/api/pipelines/"+p.ID+"/validate", p)
			if response.Code != http.StatusOK || strings.TrimSpace(response.Body.String()) != `{"errors":[]}` {
				t.Fatalf("condition validation: %d %s", response.Code, response.Body.String())
			}

			response = requestAPI(t, handler, "POST", "/api/runs", map[string]any{"pipelineId": p.ID, "repositoryId": repo.ID, "branch": "main"})
			var started model.Run
			if response.Code != http.StatusCreated || json.Unmarshal(response.Body.Bytes(), &started) != nil {
				t.Fatalf("condition start: %d %s", response.Code, response.Body.String())
			}

			result := waitRun(t, engine, started.ID)
			if result.Status != "success" || result.Nodes["condition"].Branch != selected || result.Nodes[selected].Status != "success" || result.Nodes[skipped].Status != "skipped" || result.Nodes[skipped].SkipReason != "branch" || result.Nodes["join"].Outputs["result"] != "joined" {
				t.Fatalf("wrong branch execution: %+v nodes=%+v", result, result.Nodes)
			}

			response = requestAPI(t, handler, "GET", "/api/runs/"+result.ID, nil)
			var history struct {
				Nodes map[string]struct {
					Branch        string
					SkipReason    string
					InputJSONText string
				}
			}
			if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &history) != nil {
				t.Fatalf("condition history: %s", response.Body.String())
			}

			var actual struct{ Result *bool }
			if json.Unmarshal([]byte(history.Nodes["condition"].InputJSONText), &actual) != nil || actual.Result == nil || *actual.Result != value || history.Nodes["condition"].Branch != selected || history.Nodes[skipped].SkipReason != "branch" {
				t.Fatalf("condition history lost resolved input or decision: %s", response.Body.String())
			}
		})
	}
}

func TestHTTPConditionRepeatPreservesAttemptInputAndSnapshot(t *testing.T) {
	engine, store, repo, p := httpFixture(t)
	handler := NewServer(store, engine, nil, t.TempDir())
	input := "{{step.result}}"
	p.Nodes = []model.Node{
		processNode("after", "test \"$(cat count.txt)\" -eq 2; printf finished", "result"),
		{ID: "condition", Type: "condition", Name: "Условие", InputJSON: &input, MaxIterations: 3, Outputs: []model.Output{{ID: "yes-out", Name: "yes"}, {ID: "no-out", Name: "no"}}},
		processNode("step", "n=$(cat count.txt 2>/dev/null || printf 0); n=$((n+1)); printf '%s' \"$n\" > count.txt; if [ \"$n\" -lt 2 ]; then printf '{\"result\":false}'; else printf '{\"result\":true}'; fi", "result"),
	}
	p.Edges = []model.Edge{{From: "step", To: "condition"}, {From: "condition", To: "after", Branch: "yes"}, {From: "condition", To: "step", Branch: "no", Loop: true}}

	response := requestAPI(t, handler, "PUT", "/api/pipelines/"+p.ID, p)
	if response.Code != http.StatusOK {
		t.Fatalf("repeat save: %d %s", response.Code, response.Body.String())
	}

	response = requestAPI(t, handler, "POST", "/api/runs", map[string]any{"pipelineId": p.ID, "repositoryId": repo.ID, "branch": "main"})
	var started model.Run
	if response.Code != http.StatusCreated || json.Unmarshal(response.Body.Bytes(), &started) != nil {
		t.Fatalf("repeat start: %d %s", response.Code, response.Body.String())
	}

	result := waitRun(t, engine, started.ID)
	if result.Status != "success" || result.Nodes["after"].Outputs["result"] != "finished" || result.Nodes["condition"].Branch != "yes" || len(result.Attempts["condition"]) != 1 || result.Attempts["condition"][0].Branch != "no" {
		t.Fatalf("repeat failed: %+v", result)
	}

	p.Nodes[1].MaxIterations = 1
	response = requestAPI(t, handler, "PUT", "/api/pipelines/"+p.ID, p)
	if response.Code != http.StatusOK {
		t.Fatal(response.Body.String())
	}

	response = requestAPI(t, handler, "GET", "/api/runs/"+result.ID, nil)
	var history struct {
		Snapshot model.Pipeline
		Attempts map[string][]struct {
			Branch        string
			InputJSONText string
		}
	}
	if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &history) != nil || history.Snapshot.Nodes[1].MaxIterations != 3 || !history.Snapshot.Edges[2].Loop || len(history.Attempts["condition"]) != 1 {
		t.Fatalf("repeat history changed: %s", response.Body.String())
	}

	var actual struct{ Result *bool }
	attempt := history.Attempts["condition"][0]
	if json.Unmarshal([]byte(attempt.InputJSONText), &actual) != nil || actual.Result == nil || *actual.Result || attempt.Branch != "no" {
		t.Fatalf("archived condition input changed: %+v", attempt)
	}
}
