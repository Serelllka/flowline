package run

import (
	"context"
	"fmt"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"flowline/internal/client/chatgpt"
	"flowline/internal/model"
)

type limitedSubscription struct{ calls atomic.Int32 }

func (*limitedSubscription) Info() model.ExecutorInfo {
	return model.ExecutorInfo{ID: "subscription", Kind: "chatgpt", Available: true, AgentAvailable: true}
}

func (s *limitedSubscription) Execute(_ context.Context, n model.Node, _, _ string, _ func(string)) (map[string]string, int, error) {
	if s.calls.Add(1) == 1 {
		return nil, -1, fmt.Errorf("OpenAI: %w", chatgpt.ErrUsageLimit)
	}

	return map[string]string{"value": n.ChatGPTMode + " " + n.ChatGPTModel}, 0, nil
}

func TestChatGPTLimitPausesRunAndAllowsLinkedContinuation(t *testing.T) {
	engine, store, repo, p := engineFixture(t)
	subscription := &limitedSubscription{}
	engine.executors["subscription"] = subscription
	first := processNode("first", "analyse", "value")
	first.Executor = "subscription"
	first.ChatGPTMode = "model"
	first.ChatGPTModel = "selected-model"
	p.Nodes = []model.Node{first, processNode("next", "printf '{{value}}'", "result")}
	p.Edges = []model.Edge{{From: "first", To: "next"}}
	started := startPipeline(t, engine, store, repo, p)

	deadline := time.Now().Add(10 * time.Second)
	var parent model.Run
	for time.Now().Before(deadline) {
		run, err := engine.Run(started.ID)
		if err != nil {
			t.Fatal(err)
		}
		parent = run
		if run.Status != "running" && run.Status != "pausing" {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if parent.Status != "paused" || parent.Nodes["first"].Status != "error" || parent.Nodes["next"].Status != "waiting" || len(parent.ControlOutcomes) != 1 || parent.ControlOutcomes[0].Kind != "chatgpt_usage_limit" || subscription.calls.Load() != 1 {
		t.Fatalf("limit handled incorrectly: %s %+v", parent.Status, parent.ControlOutcomes)
	}

	p.Nodes[0].ChatGPTMode = "agent"
	p.Nodes[0].ChatGPTModel = "different-model"
	if err := store.SavePipeline(p); err != nil {
		t.Fatal(err)
	}
	req := model.ContinuationRequest{CheckpointID: parent.CheckpointID, StartNodeID: "first", RequestID: model.NewID()}
	preview, err := engine.PreviewContinuation(t.Context(), parent.ID, req)
	if err != nil {
		t.Fatal(err)
	}
	req.PreviewHash = preview.Hash
	child, err := engine.Continue(t.Context(), parent.ID, req)
	if err != nil {
		t.Fatal(err)
	}
	result := waitRun(t, engine, child.ID)
	if result.Status != "success" || result.Nodes["next"].Outputs["result"] != "model selected-model" || subscription.calls.Load() != 2 || result.ParentRunID != parent.ID {
		t.Fatalf("continuation lost snapshot or output: %s %+v", result.Status, result.Nodes)
	}
}

func TestChatGPTMissingSubscriptionAndMismatchedProfilesBlockRun(t *testing.T) {
	engine, store, repo, p := engineFixture(t)
	if err := engine.InitializeExecutors([]model.ExecutorConfig{{ID: "subscription", Kind: "chatgpt", Name: "ChatGPT"}}); err != nil {
		t.Fatal(err)
	}
	engine.executors["test-process"] = integrationExecutor{}

	for _, test := range []struct{ id, mode, name, reason string }{
		{"subscription", "", "", "выберите режим"},
		{"subscription", "model", "gpt-test", "Подключите ChatGPT"},
		{"test-process", "agent", "gpt-test", "нужен исполнитель ChatGPT"},
	} {
		node := processNode("step", "echo hello", "answer")
		node.Executor, node.ChatGPTMode, node.ChatGPTModel = test.id, test.mode, test.name
		p.Nodes = []model.Node{node}
		if err := store.SavePipeline(p); err != nil {
			t.Fatal(err)
		}
		if _, err := engine.Start(t.Context(), p.ID, repo.ID, "main", 0); err == nil || !strings.Contains(err.Error(), test.reason) {
			t.Fatalf("wanted %q, got %v", test.reason, err)
		}
	}
	if runs, err := engine.Runs(); err != nil || len(runs) != 0 {
		t.Fatal("invalid configuration reached scheduler")
	}
}
