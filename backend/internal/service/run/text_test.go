package run

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"flowline/internal/cli/process"
	"flowline/internal/model"
)

func textNode(id, value string) model.Node {
	return model.Node{ID: id, Type: "text", Name: id, Text: value, Outputs: []model.Output{{ID: id + "-out", Name: "text"}}}
}

// Test-only executor echoes the actual AI instructions through a real process.
type promptEchoExecutor struct{}

func (promptEchoExecutor) Info() model.ExecutorInfo {
	return model.ExecutorInfo{ID: "prompt-echo", Name: "Prompt echo", Available: true}
}

func (promptEchoExecutor) Execute(ctx context.Context, node model.Node, cwd, prompt string, log func(string)) (map[string]string, int, error) {
	output, code, err := process.RunProcess(ctx, []string{"/bin/cat"}, cwd, prompt, log)

	return map[string]string{node.Outputs[0].Name: output}, code, err
}

func TestTextNodesRunWithoutExecutorsAndKeepLiteralEmptyValues(t *testing.T) {
	engine, store, repo, p := engineFixture(t)
	if err := engine.InitializeExecutors(nil); err != nil {
		t.Fatal(err)
	}

	literal := "  {{branch}}\n{{unfinished\x00end  "
	p.Nodes = []model.Node{textNode("literal", literal), textNode("empty", "")}
	p.Nodes[0].Prompt = "unused {{invalid"
	p.Nodes[0].Command = "exit 99"
	p.Nodes[0].InputJSON = inputText("{not JSON")
	p.Nodes[0].Executor = "missing-unused-executor"
	userFile := filepath.Join(repo.Path, "base.txt")
	if err := os.WriteFile(userFile, []byte("unsaved user data"), 0600); err != nil {
		t.Fatal(err)
	}

	started := startPipeline(t, engine, store, repo, p)
	result := waitRun(t, engine, started.ID)
	if result.Status != "success" {
		t.Fatalf("text-only run failed: %+v", result)
	}
	for _, expected := range p.Nodes {
		state := result.Nodes[expected.ID]
		value, exists := state.Outputs["text"]
		if !exists || value != expected.Text || state.Status != "success" || state.ExitCode != nil || state.Prompt != "" || state.Command != "" || len(state.InputJSON) != 0 || state.Commit == "" {
			t.Fatalf("Text invoked an executor, changed its value or lost Git ancestry: %+v", state)
		}
	}
	if contents, err := os.ReadFile(userFile); err != nil || string(contents) != "unsaved user data" {
		t.Fatalf("user changes lost: %q %v", contents, err)
	}
}

func TestTextPromptReachesAIAndHistoryKeepsBindingAndText(t *testing.T) {
	engine, store, repo, p := engineFixture(t)
	engine.executors = map[string]model.Executor{"prompt-echo": promptEchoExecutor{}}
	literal := "  Follow these instructions literally: {{branch}} and {{unfinished\n"
	ai := model.Node{ID: "ai", Type: "ai", Name: "AI", Executor: "prompt-echo", Prompt: "unused {{broken", PromptSource: &model.Source{NodeID: "instructions", OutputID: "instructions-out"}, InputJSON: inputText(`{"branch":"{{branch}}"}`), Outputs: []model.Output{{ID: "ai-out", Name: "result"}}}
	p.Nodes = []model.Node{commandNode("develop", "printf carried > carried.txt"), textNode("instructions", literal), ai}
	p.Edges = []model.Edge{{From: "develop", To: "ai"}, {From: "instructions", To: "ai"}}

	started := startPipeline(t, engine, store, repo, p)
	p.Nodes[1].Text = "changed after start"
	p.Nodes[2].PromptSource = nil
	p.Nodes[2].Prompt = "another prompt"
	if err := store.SavePipeline(p); err != nil {
		t.Fatal(err)
	}

	result := waitRun(t, engine, started.ID)
	state := result.Nodes["ai"]
	if result.Status != "success" || !strings.HasPrefix(state.Prompt, literal+"\n\nFlowline JSON input") || state.Outputs["result"] != state.Prompt {
		t.Fatalf("actual AI prompt was not the connected value: status=%s state=%+v", result.Status, state)
	}
	if result.Snapshot.Nodes[1].Text != literal || result.Snapshot.Nodes[2].PromptSource == nil || result.Snapshot.Nodes[2].PromptSource.OutputID != "instructions-out" {
		t.Fatal("run configuration changed after editing the pipeline")
	}
	var input struct {
		Data         map[string]string
		Predecessors map[string]map[string]string
	}
	if err := json.Unmarshal(state.InputJSON, &input); err != nil || input.Data["branch"] != "main" || input.Predecessors["instructions"]["text"] != literal {
		t.Fatalf("JSON data or predecessor lost: %s %v", state.InputJSON, err)
	}
	if contents, err := os.ReadFile(filepath.Join(state.Worktree, "carried.txt")); err != nil || string(contents) != "carried" {
		t.Fatalf("AI did not combine CMD changes with the Text prompt: %q %v", contents, err)
	}

	persisted, err := store.Run(result.ID)
	if err != nil || persisted.Nodes["ai"].Prompt != state.Prompt || persisted.Snapshot.Nodes[1].Text != literal || persisted.Snapshot.Nodes[2].PromptSource == nil {
		t.Fatalf("saved history lost text/prompt configuration: %+v %v", persisted, err)
	}
}

func TestEmptyTextPromptFailsAIAndSkipsDependents(t *testing.T) {
	engine, store, repo, p := engineFixture(t)
	p.Nodes = []model.Node{textNode("instructions", " \n\t"), processNode("ai", "printf fallback-must-not-run", "result"), commandNode("dependent", ":")}
	p.Nodes[1].PromptSource = &model.Source{NodeID: "instructions", OutputID: "instructions-out"}
	p.Edges = []model.Edge{{From: "instructions", To: "ai"}, {From: "ai", To: "dependent"}}

	started := startPipeline(t, engine, store, repo, p)
	result := waitRun(t, engine, started.ID)
	state := result.Nodes["ai"]
	if result.Status != "error" || result.Nodes["instructions"].Status != "success" || state.Status != "error" || !strings.Contains(state.Error, "prompt получил пустой текст") || state.ExitCode != nil || state.Prompt != "" || len(state.Outputs) != 0 || result.Nodes["dependent"].Status != "skipped" {
		t.Fatalf("empty connected prompt fell back to inline instructions: %+v", result)
	}
}
