package graph

import (
	"encoding/json"
	"strings"
	"testing"

	"flowline/internal/model"
)

func conditionFixture(input string) model.Node {
	return model.Node{ID: "choice", Name: "Condition", Type: "condition", InputJSON: &input, MaxIterations: 3, Outputs: []model.Output{{ID: "yes-id", Name: "yes"}, {ID: "no-id", Name: "no"}}}
}

func TestConditionStrictJSONAndReferences(t *testing.T) {
	for _, tt := range []struct {
		name, input, upstream, branch string
		invalid                       bool
	}{
		{"true", `{"result":true}`, "", "yes", false},
		{"false", `{"result":false}`, "", "no", false},
		{"whole object", `{{source.result}}`, `{"result":true,"number":9007199254740993}`, "yes", false},
		{"quoted whole object", `"{{source.result}}"`, `{"result":false}`, "no", false},
		{"boolean property", `{"result":"{{source.result}}"}`, `true`, "yes", false},
		{"false property", `{"result":"{{source.result}}"}`, `false`, "no", false},
		{"literal string", `{"result":"true"}`, "", "", true},
		{"number", `{"result":1}`, "", "", true},
		{"null", `{"result":null}`, "", "", true},
		{"missing", `{}`, "", "", true},
		{"array", `[true]`, "", "", true},
		{"whole boolean", `{{source.result}}`, `true`, "", true},
		{"object property", `{"result":"{{source.result}}"}`, `{"result":true}`, "", true},
		{"quoted boolean upstream", `{"result":"{{source.result}}"}`, `"true"`, "", true},
		{"expression", `{"result":"{{source.result}} == true"}`, `true`, "", true},
		{"extra JSON", `{"result":true} {}`, "", "", true},
		{"missing token", `{{absent}}`, "", "", true},
	} {
		t.Run(tt.name, func(t *testing.T) {
			resolved, branch, err := ResolveCondition(conditionFixture(tt.input), map[string]string{"source.result": tt.upstream})
			if tt.invalid {
				if err == nil {
					t.Fatalf("accepted invalid condition: %s %s", resolved, branch)
				}
				return
			}

			if err != nil || branch != tt.branch || !json.Valid(resolved) {
				t.Fatalf("resolve: %s %s %v", resolved, branch, err)
			}
			if strings.Contains(tt.upstream, "9007199254740993") && !strings.Contains(string(resolved), "9007199254740993") {
				t.Fatal("condition JSON lost numeric precision")
			}
		})
	}
}

func TestConditionGraphValidationAndOutputRename(t *testing.T) {
	p := model.Pipeline{ID: "p", Name: "Pipeline", Nodes: []model.Node{
		{ID: "source", Type: "text", Name: "Source", Outputs: []model.Output{{ID: "result-id", Name: "result"}}},
		conditionFixture(`{{source.result}}`),
		{ID: "after", Type: "cmd", Name: "After", Command: ":", Outputs: []model.Output{{ID: "stdout-id", Name: "stdout"}}},
	}, Edges: []model.Edge{{From: "source", To: "choice"}, {From: "choice", To: "after", Branch: "yes"}}}
	if problems := ValidateGraph(p); len(problems) > 0 {
		t.Fatal(problems)
	}
	if err := model.ValidateDraft(p); err != nil {
		t.Fatal(err)
	}

	if err := RenameOutput(&p, "source", "result-id", "decision"); err != nil || *p.Nodes[1].InputJSON != "{{source.decision}}" {
		t.Fatalf("rename lost condition binding: %s %v", *p.Nodes[1].InputJSON, err)
	}
	if err := RenameOutput(&p, "choice", "yes-id", "approved"); err == nil {
		t.Fatal("condition outputs were renamed")
	}

	for _, edge := range []model.Edge{{From: "choice", To: "after"}, {From: "source", To: "choice", Branch: "yes"}, {From: "source", To: "choice", Loop: true}} {
		bad := p
		bad.Edges = []model.Edge{edge}
		if len(ValidateGraph(bad)) == 0 || model.ValidateDraft(bad) == nil {
			t.Fatalf("accepted malformed edge: %+v", edge)
		}
	}
}

func TestConditionRepeatRegions(t *testing.T) {
	base := model.Pipeline{ID: "p", Name: "Pipeline", Nodes: []model.Node{
		{ID: "start", Type: "cmd", Name: "Start", Command: ":", Outputs: []model.Output{{ID: "out", Name: "stdout"}}},
		conditionFixture(`{"result":true}`),
		{ID: "end", Type: "cmd", Name: "End", Command: ":", Outputs: []model.Output{{ID: "out-end", Name: "stdout"}}},
	}, Edges: []model.Edge{{From: "start", To: "choice"}, {From: "choice", To: "start", Branch: "no", Loop: true}, {From: "choice", To: "end", Branch: "yes"}}}
	if issues := ValidateGraph(base); len(issues) != 0 {
		t.Fatal(issues)
	}

	for _, tt := range []struct {
		name string
		edit func(*model.Pipeline)
	}{
		{"unmarked cycle", func(p *model.Pipeline) { p.Edges[1].Loop = false }},
		{"missing forward path", func(p *model.Pipeline) { p.Edges = p.Edges[1:] }},
		{"body exit", func(p *model.Pipeline) { p.Edges = append(p.Edges, model.Edge{From: "start", To: "end"}) }},
		{"multiple repeats", func(p *model.Pipeline) {
			p.Edges = append(p.Edges, model.Edge{From: "choice", To: "start", Branch: "yes", Loop: true})
		}},
		{"zero limit", func(p *model.Pipeline) { p.Nodes[1].MaxIterations = 0 }},
		{"large limit", func(p *model.Pipeline) { p.Nodes[1].MaxIterations = 101 }},
		{"legacy mixed", func(p *model.Pipeline) {
			p.Loop = &model.LoopConfig{StartNodeID: "start", EndNodeID: "choice", VerdictOutputID: "yes-id", FeedbackOutputID: "no-id", MaxIterations: 3}
		}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			p := base
			p.Nodes = append([]model.Node(nil), base.Nodes...)
			p.Edges = append([]model.Edge(nil), base.Edges...)
			tt.edit(&p)
			if issues := ValidateGraph(p); len(issues) == 0 {
				t.Fatal("accepted invalid repeat graph")
			}
		})
	}
}
