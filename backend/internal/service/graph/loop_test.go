package graph

import (
	"strings"
	"testing"

	"flowline/internal/model"
)

func loopPipeline() model.Pipeline {
	return model.Pipeline{ID: "loop", Name: "Loop", Nodes: []model.Node{
		{ID: "task", Type: "text", Name: "Task", Text: "task", Outputs: []model.Output{{ID: "task-out", Name: "task"}}},
		{ID: "dev", Type: "ai", Name: "Developer", Executor: "test", Prompt: "{{loop_feedback}} / {{loop_iteration}}", Outputs: []model.Output{{ID: "changes-out", Name: "changes"}}},
		{ID: "check", Type: "ai", Name: "Tester", Executor: "test", Prompt: "Check", Outputs: []model.Output{{ID: "verdict-out", Name: "verdict"}, {ID: "feedback-out", Name: "feedback"}}},
		{ID: "after", Type: "cmd", Name: "After", Command: ":", Outputs: []model.Output{{ID: "after-out", Name: "stdout"}}},
	}, Edges: []model.Edge{{From: "task", To: "dev"}, {From: "dev", To: "check"}, {From: "check", To: "after"}}, Loop: &model.LoopConfig{StartNodeID: "dev", EndNodeID: "check", VerdictOutputID: "verdict-out", FeedbackOutputID: "feedback-out", MaxIterations: 3}}
}

func TestLoopValidationAndStableOutputReferences(t *testing.T) {
	p := loopPipeline()
	if issues := ValidateGraph(p); len(issues) != 0 {
		t.Fatal(issues)
	}

	body, err := LoopBody(p)
	if err != nil || len(body) != 2 || !body["dev"] || !body["check"] {
		t.Fatalf("wrong body: %v %v", body, err)
	}

	if err := RenameOutput(&p, "check", "verdict-out", "decision"); err != nil {
		t.Fatal(err)
	}
	if p.Loop.VerdictOutputID != "verdict-out" || len(ValidateGraph(p)) != 0 {
		t.Fatal("output rename broke stable loop reference")
	}

	for _, scenario := range []struct {
		name string
		edit func(*model.Pipeline)
		want string
	}{
		{"no path", func(p *model.Pipeline) { p.Edges = p.Edges[:1] }, "нет пути"},
		{"missing output", func(p *model.Pipeline) { p.Loop.VerdictOutputID = "gone" }, "нет результата"},
		{"Text start", func(p *model.Pipeline) { p.Loop.StartNodeID = "task" }, "тип AI или CMD"},
		{"escape", func(p *model.Pipeline) { p.Edges = append(p.Edges, model.Edge{From: "dev", To: "after"}) }, "обходит проверку"},
		{"ordinary back edge", func(p *model.Pipeline) { p.Edges = append(p.Edges, model.Edge{From: "check", To: "dev"}) }, "Граф содержит цикл"},
	} {
		t.Run(scenario.name, func(t *testing.T) {
			p := loopPipeline()
			scenario.edit(&p)
			if issues := ValidateGraph(p); !strings.Contains(strings.Join(issues, ";"), scenario.want) {
				t.Fatalf("want %q, got %v", scenario.want, issues)
			}
		})
	}
}

func TestLoopBodyIncludesBothBranchesButNotExternalNodes(t *testing.T) {
	p := loopPipeline()
	for _, id := range []string{"left", "right"} {
		p.Nodes = append(p.Nodes, model.Node{ID: id, Type: "cmd", Name: id, Command: ":", Outputs: []model.Output{{ID: id + "-out", Name: "stdout"}}})
		p.Edges = append(p.Edges, model.Edge{From: "dev", To: id}, model.Edge{From: id, To: "check"}, model.Edge{From: "task", To: id})
	}

	body, err := LoopBody(p)
	if err != nil || len(body) != 4 || !body["left"] || !body["right"] || body["task"] || body["after"] {
		t.Fatalf("incorrect fork/join body: %v %v", body, err)
	}
}
