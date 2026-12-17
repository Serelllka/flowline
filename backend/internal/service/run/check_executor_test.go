package run

import (
	"context"
	"fmt"
	"sync/atomic"
	"testing"

	"flowline/internal/model"
)

type checkRoutingExecutor struct {
	normalCalls atomic.Int32
	checkCalls  atomic.Int32
}

func (*checkRoutingExecutor) Info() model.ExecutorInfo {
	return model.ExecutorInfo{ID: "check-routing", Available: true}
}

func (e *checkRoutingExecutor) Execute(_ context.Context, node model.Node, _, _ string, _ func(string)) (map[string]string, int, error) {
	e.normalCalls.Add(1)

	return map[string]string{node.Outputs[0].Name: "normal"}, 0, nil
}

func (e *checkRoutingExecutor) ExecuteCheck(_ context.Context, node model.Node, _, _ string, loop model.LoopConfig, _ func(string)) (map[string]string, int, error) {
	if loop.EndNodeID != node.ID || node.ID != "check" {
		return nil, 1, fmt.Errorf("check extension called for non-checker %s", node.ID)
	}
	e.checkCalls.Add(1)

	return map[string]string{"verdict": "OK", "feedback": "approved"}, 0, nil
}

func TestCheckExecutorExtensionOnlyRunsForLoopEnd(t *testing.T) {
	engine, store, repo, p := engineFixture(t)
	executor := &checkRoutingExecutor{}
	engine.executors[executor.Info().ID] = executor
	p.Nodes = []model.Node{
		{ID: "dev", Type: "ai", Name: "Developer", Executor: executor.Info().ID, Prompt: "Develop", Outputs: []model.Output{{ID: "dev-out", Name: "changes"}}},
		{ID: "check", Type: "ai", Name: "Tester", Executor: executor.Info().ID, Prompt: "Test", Outputs: []model.Output{{ID: "check-out", Name: "verdict"}, {ID: "check-feedback", Name: "feedback"}}},
		{ID: "after", Type: "ai", Name: "After", Executor: executor.Info().ID, Prompt: "After", Outputs: []model.Output{{ID: "after-out", Name: "result"}}},
	}
	p.Edges = []model.Edge{{From: "dev", To: "check"}, {From: "check", To: "after"}}
	p.Loop = &model.LoopConfig{StartNodeID: "dev", EndNodeID: "check", VerdictOutputID: "check-out", FeedbackOutputID: "check-feedback", MaxIterations: 3}

	started := startPipeline(t, engine, store, repo, p)
	result := waitRun(t, engine, started.ID)
	if result.Status != "success" || executor.normalCalls.Load() != 2 || executor.checkCalls.Load() != 1 {
		t.Fatalf("incorrect executor routing: status=%s normal=%d check=%d", result.Status, executor.normalCalls.Load(), executor.checkCalls.Load())
	}
}
