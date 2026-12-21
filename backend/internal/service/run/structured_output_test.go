package run

import (
	"bytes"
	"context"
	"encoding/json"
	"maps"
	"slices"
	"strings"
	"testing"

	"flowline/internal/model"
)

type structuredExecutor struct{ response string }

func (structuredExecutor) Info() model.ExecutorInfo {
	return model.ExecutorInfo{ID: "structured", Available: true}
}

func (e structuredExecutor) Execute(_ context.Context, node model.Node, _, _ string, _ func(string)) (map[string]string, int, error) {
	out, err := model.ParseNamedOutputs(node, e.response, false)

	return out, 0, err
}

func TestStructuredOutputsReachConnectedAIAndCMD(t *testing.T) {
	engine, store, repo, p := engineFixture(t)
	engine.executors = map[string]model.Executor{
		"structured":  structuredExecutor{response: `{"report":{"count":9007199254740993},"checks":"[true,false]","note":"not JSON"}`},
		"prompt-echo": promptEchoExecutor{},
	}
	outputs := []model.Output{
		{ID: "o1", Name: "report", Format: "json"},
		{ID: "o2", Name: "checks", Format: "json"},
		{ID: "o3", Name: "note"},
	}
	p.Nodes = []model.Node{
		{ID: "make", Name: "Make", Type: "ai", Executor: "structured", Prompt: "Produce results", Outputs: outputs},
		{ID: "review", Name: "Review", Type: "ai", Executor: "prompt-echo", Prompt: "Review", Outputs: []model.Output{{ID: "summary", Name: "summary"}}},
		commandNode("read", "cat"),
	}
	p.Edges = []model.Edge{{From: "make", To: "review"}, {From: "make", To: "read"}}

	started := startPipeline(t, engine, store, repo, p)
	result := waitRun(t, engine, started.ID)
	if result.Status != "success" {
		t.Fatalf("run failed: %s", result.Error)
	}

	saved, err := store.Run(started.ID)
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(saved.Snapshot.Nodes[0].Outputs, outputs) {
		t.Fatal("snapshot lost output IDs, names or formats")
	}

	instructions := saved.Nodes["make"].Prompt
	if !strings.Contains(instructions, `"report"`) || !strings.Contains(instructions, `"checks"`) || strings.Contains(instructions, `"note"`) {
		t.Fatal("JSON instructions must name only structured outputs")
	}

	want := map[string]string{"report": `{"count":9007199254740993}`, "checks": "[true,false]", "note": "not JSON"}
	if !maps.Equal(saved.Nodes["make"].Outputs, want) {
		t.Fatal("stored values differ from named outputs")
	}

	_, ai, ok := strings.Cut(saved.Nodes["review"].Outputs["summary"], "\n\nFlowline JSON input (data for these instructions):\n")
	if !ok {
		t.Fatal("AI did not receive an input envelope")
	}
	for recipient, input := range map[string]string{"AI": ai, "CMD": saved.Nodes["read"].Stdout} {
		var envelope struct {
			Data         map[string]any
			Predecessors map[string]map[string]string
		}
		if err := json.Unmarshal([]byte(input), &envelope); err != nil {
			t.Fatalf("%s: %v", recipient, err)
		}
		if len(envelope.Data) != 0 || len(envelope.Predecessors) != 1 || !maps.Equal(envelope.Predecessors["make"], want) {
			t.Errorf("%s did not receive all named results through the edge alone", recipient)
		}
	}
}

func TestStructuredOutputsRejectInvalidJSONWithoutDisclosure(t *testing.T) {
	for name, response := range map[string]string{
		"malformed": `{"report":"{token=STRUCTURED_FIXTURE_ONLY"}`,
		"scalar":    `{"report":"true"}`,
		"empty":     `{"report":""}`,
	} {
		t.Run(name, func(t *testing.T) {
			engine, store, repo, p := engineFixture(t)
			engine.executors = map[string]model.Executor{"structured": structuredExecutor{response: response}}
			p.Nodes = []model.Node{
				{ID: "make", Name: "Make", Type: "ai", Executor: "structured", Prompt: "Produce results", Outputs: []model.Output{{ID: "o1", Name: "report", Format: "json"}}},
				commandNode("read", "cat"),
			}
			p.Edges = []model.Edge{{From: "make", To: "read"}}

			started := startPipeline(t, engine, store, repo, p)
			result := waitRun(t, engine, started.ID)
			if result.Status != "error" || result.Nodes["make"].Status != "error" || result.Nodes["read"].Status != "skipped" {
				t.Fatal("invalid result was accepted or propagated")
			}
			if !strings.Contains(result.Nodes["make"].Error, "report") {
				t.Fatal("error does not identify invalid output")
			}

			saved, err := store.Run(started.ID)
			if err != nil {
				t.Fatal(err)
			}
			data, err := json.Marshal(saved)
			if err != nil {
				t.Fatal(err)
			}
			if bytes.Contains(data, []byte("STRUCTURED_FIXTURE_ONLY")) {
				t.Fatal("stored run exposed sensitive output")
			}
		})
	}
}

func TestStructuredTemplateOutputRoundTrip(t *testing.T) {
	_, store, _, _ := engineFixture(t)
	template := model.BlockTemplate{
		ID: "review", Name: "Review", Type: "ai", Executor: "structured", Prompt: "Review", InputJSON: inputText("{}"),
		Outputs: []model.TemplateOutput{{Key: "first", Name: "report", Format: "json"}, {Key: "second", Name: "note"}},
	}

	if _, err := store.SaveTemplate(template); err != nil {
		t.Fatal(err)
	}
	saved, err := store.Template(template.ID)
	if err != nil {
		t.Fatal(err)
	}

	if !slices.Equal(saved.Outputs, template.Outputs) {
		t.Fatal("template lost output keys, names or formats")
	}

	template.Outputs[0].Format = "xml"
	if _, err := store.SaveTemplate(template); err == nil {
		t.Fatal("unsupported output format accepted")
	}

	template.Type, template.Command = "cmd", "cat"
	template.Outputs = []model.TemplateOutput{{Name: "stdout", Format: "json"}}
	if _, err := store.SaveTemplate(template); err == nil {
		t.Fatal("CMD accepted an AI-only output format")
	}
}
