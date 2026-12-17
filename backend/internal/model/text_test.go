package model

import (
	"strings"
	"testing"
)

func TestDraftRejectsIncomingTextEdges(t *testing.T) {
	p := Pipeline{ID: "pipeline", Name: "Draft", Nodes: []Node{
		{ID: "text", Type: "text"},
		{ID: "ai", Type: "ai"},
	}, Edges: []Edge{{From: "text", To: "ai"}}}

	if err := ValidateDraft(p); err != nil {
		t.Fatalf("Text output connection rejected: %v", err)
	}

	p.Edges = []Edge{{From: "ai", To: "text"}}
	if err := ValidateDraft(p); err == nil || !strings.Contains(err.Error(), "не принимает входящие связи") {
		t.Fatalf("expected incoming Text edge error, got %v", err)
	}
}

func TestTextTemplateNormalizesOnlyExecutionConfiguration(t *testing.T) {
	for _, value := range []string{"", " \n", "Literal {{branch}} and {{unfinished\x00text"} {
		invalidJSON := "{not JSON"
		template := BlockTemplate{ID: "text", Name: "Instructions", Type: "text", Text: value, Executor: "irrelevant", Prompt: "ignored", Command: "ignored", InputJSON: &invalidJSON, Outputs: []TemplateOutput{{Name: "text"}}}

		saved, err := NormalizeBlockTemplate(template)
		if err != nil || saved.Text != value || saved.Executor != "" || saved.Prompt != "" || saved.Command != "" || saved.InputJSON == nil || *saved.InputJSON != "{}" {
			t.Fatalf("text template changed: %+v %v", saved, err)
		}
	}

	for _, outputs := range [][]TemplateOutput{nil, {{Name: "one"}, {Name: "two"}}, {{Name: "text", Source: "stdout"}}} {
		if _, err := NormalizeBlockTemplate(BlockTemplate{ID: "text", Name: "Text", Type: "text", Outputs: outputs}); err == nil {
			t.Fatalf("invalid text outputs accepted: %+v", outputs)
		}
	}
}

func TestDraftPromptBindingShapeAndTextExecutionType(t *testing.T) {
	ignored := "not JSON"
	p := Pipeline{ID: "pipeline", Name: "Draft", Nodes: []Node{
		{ID: "text", Type: "text", Text: "{{literal}}", InputJSON: &ignored},
		{ID: "ai", Type: "ai", PromptSource: &Source{NodeID: "missing-draft-source", OutputID: "output"}},
	}}
	if err := ValidateDraft(p); err != nil {
		t.Fatalf("unresolved draft should save: %v", err)
	}
	if p.Nodes[0].ExecutionType() != "text" || p.Nodes[0].UsesJSONInput() {
		t.Fatal("Text must not parse the unused JSON field")
	}

	for _, source := range []*Source{{NodeID: "bad/path", OutputID: "output"}, {NodeID: "node", OutputID: ""}} {
		p.Nodes[1].PromptSource = source
		if err := ValidateDraft(p); err == nil {
			t.Fatalf("invalid prompt binding accepted: %+v", source)
		}
	}
	p.Nodes[1].Type = "cmd"
	p.Nodes[1].PromptSource = &Source{NodeID: "text", OutputID: "output"}
	if err := ValidateDraft(p); err == nil {
		t.Fatal("CMD accepted a prompt binding")
	}
}
