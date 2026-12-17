package graph

import (
	"strings"
	"testing"

	"flowline/internal/model"
)

func promptPipeline() model.Pipeline {
	ignored := "{not JSON"

	return model.Pipeline{ID: "pipeline", Name: "Text prompt", Nodes: []model.Node{
		{ID: "text", Type: "text", Name: "Instructions", Text: "Keep {{literal}} and {{unfinished", Prompt: "{{ignored", InputJSON: &ignored, Outputs: []model.Output{{ID: "text-out", Name: "text"}}},
		{ID: "ai", Type: "ai", Name: "AI", Executor: "test", Prompt: "ignored {{broken", PromptSource: &model.Source{NodeID: "text", OutputID: "text-out"}, Outputs: []model.Output{{ID: "ai-out", Name: "result"}}},
	}, Edges: []model.Edge{{From: "text", To: "ai"}}}
}

func TestTextAndConnectedPromptRemainLiteralAcrossRename(t *testing.T) {
	p := promptPipeline()
	if issues := ValidateGraph(p); len(issues) != 0 {
		t.Fatal(issues)
	}

	runs := map[string]*model.NodeRun{"text": {Status: "success", Outputs: map[string]string{"text": p.Nodes[0].Text}}}
	inputs, err := ResolveInputs(p, p.Nodes[1], model.GitContext{Branch: "main"}, runs)
	if err != nil {
		t.Fatal(err)
	}

	prompt, err := ResolvePrompt(p, p.Nodes[1], inputs, runs)
	if err != nil || prompt != p.Nodes[0].Text {
		t.Fatalf("bound text was substituted: %q %v", prompt, err)
	}

	binding := *p.Nodes[1].PromptSource
	if err := RenameOutput(&p, "text", "text-out", "instructions"); err != nil {
		t.Fatal(err)
	}
	if *p.Nodes[1].PromptSource != binding || p.Nodes[0].Text != prompt || p.Nodes[1].Prompt != "ignored {{broken" {
		t.Fatal("renaming changed stable binding or literal text")
	}

	runs["text"].Outputs = map[string]string{"instructions": prompt}
	renamed, err := ResolvePrompt(p, p.Nodes[1], nil, runs)
	if err != nil || renamed != prompt {
		t.Fatalf("renamed binding lost its result: %q %v", renamed, err)
	}

	p.Nodes[1].PromptSource = nil
	p.Nodes[1].Prompt = "Use {{branch}}"
	inline, err := ResolvePrompt(p, p.Nodes[1], inputs, runs)
	if err != nil || inline != "Use main" {
		t.Fatalf("inline fallback stopped rendering: %q %v", inline, err)
	}
}

func TestValidatePromptSourcesAndTextOutputs(t *testing.T) {
	for _, scenario := range []struct {
		name   string
		mutate func(*model.Pipeline)
		want   string
	}{
		{"missing edge", func(p *model.Pipeline) { p.Edges = nil }, "прямую связь"},
		{"missing node", func(p *model.Pipeline) { p.Nodes = p.Nodes[1:] }, "отсутствующий блок"},
		{"missing output", func(p *model.Pipeline) { p.Nodes[1].PromptSource.OutputID = "gone" }, "отсутствующий результат"},
		{"invalid output ID", func(p *model.Pipeline) { p.Nodes[1].PromptSource.OutputID = "../bad" }, "promptSource"},
		{"binding on text", func(p *model.Pipeline) { p.Nodes[0].PromptSource = p.Nodes[1].PromptSource }, "только AI"},
		{"binding on CMD", func(p *model.Pipeline) { p.Nodes[1].Type, p.Nodes[1].Command = "cmd", "cat" }, "только AI"},
		{"no text output", func(p *model.Pipeline) { p.Nodes[0].Outputs = nil }, "один выход"},
		{"two text outputs", func(p *model.Pipeline) {
			p.Nodes[0].Outputs = append(p.Nodes[0].Outputs, model.Output{ID: "other", Name: "other"})
		}, "один выход"},
		{"cycle", func(p *model.Pipeline) { p.Edges = append(p.Edges, model.Edge{From: "ai", To: "text"}) }, "цикл"},
		{"incoming Text edge without cycle", func(p *model.Pipeline) {
			p.Nodes[1].PromptSource = nil
			p.Nodes[1].Prompt = "Instructions"
			p.Edges = []model.Edge{{From: "ai", To: "text"}}
		}, "не принимает входящие связи"},
		{"JSON still validated", func(p *model.Pipeline) { input := `{"x":"{{missing}}"}`; p.Nodes[1].InputJSON = &input }, "отсутствующий вход"},
	} {
		t.Run(scenario.name, func(t *testing.T) {
			p := promptPipeline()
			scenario.mutate(&p)

			if issues := ValidateGraph(p); !strings.Contains(strings.Join(issues, ";"), scenario.want) {
				t.Fatalf("wanted %q, got %v", scenario.want, issues)
			}
		})
	}

	p := promptPipeline()
	p.Nodes[0].Text = ""
	if issues := ValidateGraph(p); len(issues) != 0 {
		t.Fatalf("empty Text is a valid value: %v", issues)
	}
}

func TestConnectedPromptRequiresSuccessfulNonemptyOutput(t *testing.T) {
	p := promptPipeline()
	for _, previous := range []*model.NodeRun{
		nil,
		{Status: "waiting", Outputs: map[string]string{"text": "pending"}},
		{Status: "error", Outputs: map[string]string{"text": "partial"}},
		{Status: "success", Outputs: map[string]string{}},
		{Status: "success", Outputs: map[string]string{"text": ""}},
		{Status: "success", Outputs: map[string]string{"text": " \n\t"}},
	} {
		if _, err := ResolvePrompt(p, p.Nodes[1], nil, map[string]*model.NodeRun{"text": previous}); err == nil {
			t.Fatalf("invalid source used as prompt: %+v", previous)
		}
	}

	// All output values are strings; the prompt port also accepts a CMD result.
	p.Nodes[0].Type, p.Nodes[0].Command, p.Nodes[0].Outputs[0].Source = "cmd", "printf instructions", "stdout"
	p.Nodes[0].InputJSON = nil
	if issues := ValidateGraph(p); len(issues) != 0 {
		t.Fatal(issues)
	}
	prompt, err := ResolvePrompt(p, p.Nodes[1], nil, map[string]*model.NodeRun{"text": {Status: "success", Outputs: map[string]string{"text": "  instructions\n"}}})
	if err != nil || prompt != "  instructions\n" {
		t.Fatalf("prompt whitespace changed: %q %v", prompt, err)
	}
}
