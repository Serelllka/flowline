package model

import (
	"strings"
	"testing"
)

func validBlockTemplate() BlockTemplate {
	input := `{"task":"{{changes}}","large":9007199254740993,"number":1e400}`

	return BlockTemplate{ID: "template-1", Name: "Разработчик", Type: "ai", Executor: "unavailable-profile", Prompt: "Используй {{previous.result}}", InputJSON: &input, Outputs: []TemplateOutput{{Name: "result"}}}
}

func TestNormalizeBlockTemplatePreservesStandaloneConfiguration(t *testing.T) {
	original := validBlockTemplate()
	original.Command = "irrelevant shell"
	original.Name = "  Разработчик  "

	got, err := NormalizeBlockTemplate(original)
	if err != nil {
		t.Fatal(err)
	}

	if got.Command != "" || got.Name != "Разработчик" || got.Executor != original.Executor || got.Prompt != original.Prompt || *got.InputJSON != *original.InputJSON {
		t.Fatalf("lost standalone data or kept irrelevant fields: %+v", got)
	}

	original.Type, original.Command = "cmd", "cat | sort"
	original.Outputs = []TemplateOutput{{Name: "stdout"}, {Name: "warnings", Source: "stderr"}, {Name: "exitCode"}}
	got, err = NormalizeBlockTemplate(original)
	if err != nil {
		t.Fatal(err)
	}

	if got.Executor != "" || got.Prompt != "" || got.Command != original.Command || got.Outputs[0].Source != "stdout" || got.Outputs[1].Source != "stderr" || got.Outputs[2].Source != "exitCode" {
		t.Fatalf("CMD configuration not normalized: %+v", got)
	}

	if original.Outputs[0].Source != "" {
		t.Fatal("normalization changed caller output slice")
	}
}

func TestNormalizeBlockTemplateRejectsInvalidConfiguration(t *testing.T) {
	for _, scenario := range []struct {
		name   string
		mutate func(*BlockTemplate)
	}{
		{"invalid ID", func(p *BlockTemplate) { p.ID = "../template" }},
		{"empty name", func(p *BlockTemplate) { p.Name = "  " }},
		{"long name", func(p *BlockTemplate) { p.Name = strings.Repeat("a", 201) }},
		{"unknown type", func(p *BlockTemplate) { p.Type = "develop" }},
		{"no executor", func(p *BlockTemplate) { p.Executor = "" }},
		{"invalid executor", func(p *BlockTemplate) { p.Executor = "a/b" }},
		{"empty prompt", func(p *BlockTemplate) { p.Prompt = "\n" }},
		{"missing JSON", func(p *BlockTemplate) { p.InputJSON = nil }},
		{"empty outputs", func(p *BlockTemplate) { p.Outputs = nil }},
		{"invalid output", func(p *BlockTemplate) { p.Outputs[0].Name = "a.b" }},
		{"long output", func(p *BlockTemplate) { p.Outputs[0].Name = strings.Repeat("a", 81) }},
		{"reserved output", func(p *BlockTemplate) { p.Outputs[0].Name = "context" }},
		{"duplicate output", func(p *BlockTemplate) { p.Outputs = append(p.Outputs, p.Outputs[0]) }},
		{"too many outputs", func(p *BlockTemplate) { p.Outputs = make([]TemplateOutput, 101) }},
		{"AI stream", func(p *BlockTemplate) { p.Outputs[0].Source = "stdout" }},
		{"empty script", func(p *BlockTemplate) { p.Type = "cmd" }},
		{"null in script", func(p *BlockTemplate) { p.Type, p.Command = "cmd", "echo\x00text" }},
		{"CMD unknown stream", func(p *BlockTemplate) { p.Type, p.Command, p.Outputs[0].Source = "cmd", "cat", "invalid" }},
		{"CMD alias without stream", func(p *BlockTemplate) { p.Type, p.Command = "cmd", "cat" }},
	} {
		t.Run(scenario.name, func(t *testing.T) {
			template := validBlockTemplate()
			scenario.mutate(&template)
			if _, err := NormalizeBlockTemplate(template); err == nil {
				t.Fatal("invalid configuration accepted")
			}
		})
	}

	for _, input := range []string{"", "{", "null", "[]", `"text"`, "{} {}", "123"} {
		t.Run("JSON "+input, func(t *testing.T) {
			template := validBlockTemplate()
			template.InputJSON = &input
			if _, err := NormalizeBlockTemplate(template); err == nil {
				t.Fatal("invalid input JSON accepted")
			}
		})
	}
}

func TestTemplatePortableArtifactAndCheckKeys(t *testing.T) {
	template := validBlockTemplate()
	template.Outputs = []TemplateOutput{{Key: "decision", Name: "decision"}, {Key: "feedback", Name: "feedback"}}
	template.ArtifactOutputs = []TemplateArtifactDeclaration{{Key: "report", Name: "Report", Kind: "text", OutputKey: "feedback"}}
	template.CheckPolicy = &TemplateCheckPolicy{DecisionOutputKey: "decision", FeedbackOutputKey: "feedback"}
	normalized, err := NormalizeBlockTemplate(template)
	if err != nil || normalized.ArtifactOutputs[0].OutputKey != "feedback" {
		t.Fatalf("portable keys lost: %+v %v", normalized, err)
	}
	template.ArtifactOutputs[0].OutputKey = "graph-instance-id"
	if _, err := NormalizeBlockTemplate(template); err == nil {
		t.Fatal("unknown graph output accepted")
	}
	template.ArtifactOutputs[0].OutputKey = "feedback"
	template.CheckPolicy.FeedbackOutputKey = "missing"
	if _, err := NormalizeBlockTemplate(template); err == nil {
		t.Fatal("unknown check output accepted")
	}
}
