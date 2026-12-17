package run

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"flowline/internal/model"
	"flowline/internal/repository/sqlite"
)

type boundaryExecutor struct {
	entered chan string
	release chan struct{}
}

func (b *boundaryExecutor) Info() model.ExecutorInfo {
	return model.ExecutorInfo{ID: "test-process", Available: true}
}
func (b *boundaryExecutor) Execute(ctx context.Context, node model.Node, cwd, prompt string, log func(string)) (map[string]string, int, error) {
	if node.ID == "first" {
		b.entered <- node.ID
		select {
		case <-b.release:
		case <-ctx.Done():
			return nil, 1, ctx.Err()
		}
	}
	return integrationExecutor{}.Execute(ctx, node, cwd, prompt, log)
}

func TestPauseDrainsThenContinuationExecutesFrozenGraph(t *testing.T) {
	engine, store, repo, p := engineFixture(t)
	barrier := &boundaryExecutor{entered: make(chan string, 1), release: make(chan struct{})}
	engine.executors["test-process"] = barrier
	p.Nodes = []model.Node{processNode("first", "printf upstream > feature.txt; printf original", "value"), processNode("second", "cat feature.txt; printf ' {{value}}'", "result")}
	p.Edges = []model.Edge{{From: "first", To: "second"}}
	started := startPipeline(t, engine, store, repo, p)
	select {
	case <-barrier.entered:
	case <-time.After(5 * time.Second):
		t.Fatal("first never entered")
	}
	if _, err := engine.Pause(started.ID); err != nil {
		t.Fatal(err)
	}
	current, _ := engine.Run(started.ID)
	if current.Status != "pausing" || current.Nodes["second"].Status != "waiting" {
		t.Fatalf("pause admitted downstream: %+v", current)
	}
	close(barrier.release)
	engine.mu.Lock()
	done := engine.active[started.ID].done
	engine.mu.Unlock()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("pause failed to drain")
	}
	parent, err := engine.Run(started.ID)
	if err != nil {
		t.Fatal(err)
	}
	if parent.Status != "paused" || parent.Nodes["first"].Status != "success" || parent.Nodes["second"].Status != "waiting" {
		t.Fatalf("bad paused boundary: %+v", parent)
	}
	p.Nodes[1].Prompt = "exit 99"
	if err := store.SavePipeline(p); err != nil {
		t.Fatal(err)
	}
	req := model.ContinuationRequest{CheckpointID: parent.CheckpointID, StartNodeID: "second", RequestID: model.NewID()}
	preview, err := engine.PreviewContinuation(context.Background(), parent.ID, req)
	if err != nil {
		t.Fatal(err)
	}
	if len(preview.Errors) > 0 || len(preview.ReusedNodeIDs) != 1 {
		t.Fatalf("bad preview %+v", preview)
	}
	req.PreviewHash = preview.Hash
	child, err := engine.Continue(context.Background(), parent.ID, req)
	if err != nil {
		t.Fatal(err)
	}
	result := waitRun(t, engine, child.ID)
	if result.Status != "success" || result.Nodes["second"].Outputs["result"] != "upstream original" {
		t.Fatalf("child failed: %s %s %+v", result.Status, result.Error, result.Nodes["second"])
	}
	if result.Nodes["first"].InheritedFrom == nil || result.Nodes["first"].AttemptID == parent.Nodes["first"].AttemptID {
		t.Fatal("missing inherited provenance")
	}
	again, err := engine.Continue(context.Background(), parent.ID, req)
	if err != nil || again.ID != child.ID {
		t.Fatalf("idempotency: %+v %v", again, err)
	}
	saved, _ := store.Run(parent.ID)
	if saved.Status != "paused" || saved.Nodes["second"].Status != "waiting" {
		t.Fatal("parent mutated")
	}
}

func TestContinueFromInputCutDoesNotLeakLaterResultOrDirtyWorktree(t *testing.T) {
	engine, store, repo, p := engineFixture(t)
	p.Nodes = []model.Node{processNode("first", "printf first > first.txt; printf first", "value"), processNode("second", "printf later > later.txt; printf done", "result")}
	p.Edges = []model.Edge{{From: "first", To: "second"}}
	parent := waitRun(t, engine, startPipeline(t, engine, store, repo, p).ID)
	if parent.Status != "success" {
		t.Fatal(parent.Error)
	}
	if err := os.WriteFile(filepath.Join(parent.Nodes["second"].Worktree, "dirty.txt"), []byte("dirty"), 0600); err != nil {
		t.Fatal(err)
	}
	prompt := "test -f first.txt; test ! -e later.txt; test ! -e dirty.txt; printf clean"
	req := model.ContinuationRequest{CheckpointID: parent.Nodes["second"].InputCheckpointID, StartNodeID: "second", RequestID: model.NewID(), Overrides: model.ContinuationOverrides{Nodes: map[string]model.NodeOverride{"second": {Prompt: &prompt}}}}
	preview, err := engine.PreviewContinuation(context.Background(), parent.ID, req)
	if err != nil {
		t.Fatal(err)
	}
	req.PreviewHash = preview.Hash
	child, err := engine.Continue(context.Background(), parent.ID, req)
	if err != nil {
		t.Fatal(err)
	}
	result := waitRun(t, engine, child.ID)
	if result.Status != "success" || result.Nodes["second"].Outputs["result"] != "clean" {
		t.Fatalf("checkpoint leakage: %s %s %+v", result.Status, result.Error, result.Nodes["second"])
	}
	if result.Nodes["second"].InputCommit != parent.Nodes["second"].InputCommit {
		t.Fatal("did not reuse exact input commit")
	}
}

func TestContinuationRestoresEarlierLoopCutAndStillRepeats(t *testing.T) {
	engine, store, repo, p := engineFixture(t)
	configureLoop(&p, retryThenOK)
	parent := waitRun(t, engine, startPipeline(t, engine, store, repo, p).ID)
	if parent.Status != "success" || len(parent.Attempts["check"]) != 1 {
		t.Fatalf("parent loop failed: %s %s", parent.Status, parent.Error)
	}
	old := parent.Attempts["check"][0]
	req := model.ContinuationRequest{CheckpointID: old.InputCheckpointID, StartNodeID: "check", RequestID: model.NewID()}
	preview, err := engine.PreviewContinuation(context.Background(), parent.ID, req)
	if err != nil {
		t.Fatal(err)
	}
	req.PreviewHash = preview.Hash
	child, err := engine.Continue(context.Background(), parent.ID, req)
	if err != nil {
		t.Fatal(err)
	}
	result := waitRun(t, engine, child.ID)
	if result.Status != "success" || result.Iteration != 2 || len(result.Attempts["check"]) != 1 || result.Attempts["check"][0].Outputs["stdout"] != "REWORK" {
		t.Fatalf("loop cut not replayed: %s %s iteration=%d attempts=%+v", result.Status, result.Error, result.Iteration, result.Attempts)
	}
	if result.Attempts["dev"][0].InheritedFrom == nil || result.Attempts["dev"][0].InheritedFrom.AttemptID != parent.Attempts["dev"][0].AttemptID {
		t.Fatal("inherited later iteration instead of selected cut")
	}
	duplicate, err := engine.Continue(context.Background(), parent.ID, req)
	if err != nil || duplicate.ID != child.ID {
		t.Fatal("loop idempotency", err)
	}
}

func TestContinuationParallelCutReexecutesUnfinishedSibling(t *testing.T) {
	engine, store, repo, p := engineFixture(t)
	p.Nodes = []model.Node{processNode("left", "printf left > left.txt; printf left", "left"), processNode("right", "printf right > right.txt; printf right", "right"), processNode("join", "test -f left.txt; test -f right.txt; printf '{{left}} {{right}}'", "result")}
	p.Edges = []model.Edge{{From: "left", To: "join"}, {From: "right", To: "join"}}
	parent := waitRun(t, engine, startPipeline(t, engine, store, repo, p).ID)
	if parent.Status != "success" {
		t.Fatal(parent.Error)
	}
	req := model.ContinuationRequest{CheckpointID: parent.Nodes["left"].InputCheckpointID, StartNodeID: "left", RequestID: model.NewID()}
	preview, err := engine.PreviewContinuation(context.Background(), parent.ID, req)
	if err != nil {
		t.Fatal(err)
	}
	req.PreviewHash = preview.Hash
	child, err := engine.Continue(context.Background(), parent.ID, req)
	if err != nil {
		t.Fatal(err)
	}
	result := waitRun(t, engine, child.ID)
	if result.Status != "success" || result.Nodes["join"].Outputs["result"] != "left right" {
		t.Fatalf("parallel continuation: %s %s", result.Status, result.Error)
	}
	cut, err := store.Checkpoint(parent.ID, req.CheckpointID)
	if err != nil {
		t.Fatal(err)
	}
	if cut.Nodes["right"].Status != "success" && result.Nodes["right"].InheritedFrom != nil {
		t.Fatal("used a sibling result produced after cut")
	}
}

func TestContinuationOfContinuationKeepsLiteralBoundPromptOverride(t *testing.T) {
	engine, store, repo, p := engineFixture(t)
	source := model.Node{ID: "prompt", Type: "text", Name: "Prompt", Text: "printf original", Outputs: []model.Output{{ID: "prompt-text", Name: "text"}}}
	target := processNode("target", "", "result")
	target.PromptSource = &model.Source{NodeID: "prompt", OutputID: "prompt-text"}
	p.Nodes = []model.Node{source, target}
	p.Edges = []model.Edge{{From: "prompt", To: "target"}}
	parent := waitRun(t, engine, startPipeline(t, engine, store, repo, p).ID)
	literal := "printf 'literal {{unknown}}'"
	req := model.ContinuationRequest{CheckpointID: parent.Nodes["target"].InputCheckpointID, StartNodeID: "target", RequestID: model.NewID(), Overrides: model.ContinuationOverrides{Nodes: map[string]model.NodeOverride{"target": {Prompt: &literal}}}}
	preview, err := engine.PreviewContinuation(context.Background(), parent.ID, req)
	if err != nil {
		t.Fatal(err)
	}
	req.PreviewHash = preview.Hash
	child, err := engine.Continue(context.Background(), parent.ID, req)
	if err != nil {
		t.Fatal(err)
	}
	child = waitRun(t, engine, child.ID)
	if child.Status != "success" || child.Nodes["target"].Outputs["result"] != "literal {{unknown}}" {
		t.Fatalf("literal override not honored: %+v", child.Nodes["target"])
	}
	req = model.ContinuationRequest{CheckpointID: child.Nodes["target"].InputCheckpointID, StartNodeID: "target", RequestID: model.NewID()}
	preview, err = engine.PreviewContinuation(context.Background(), child.ID, req)
	if err != nil {
		t.Fatal(err)
	}
	req.PreviewHash = preview.Hash
	grandchild, err := engine.Continue(context.Background(), child.ID, req)
	if err != nil {
		t.Fatal(err)
	}
	grandchild = waitRun(t, engine, grandchild.ID)
	if grandchild.Status != "success" || grandchild.Nodes["target"].Outputs["result"] != "literal {{unknown}}" {
		t.Fatalf("effective parent prompt lost: %+v", grandchild.Nodes["target"])
	}
}

func TestInheritedSourceContinuationCanCarryChildEffectiveOverrides(t *testing.T) {
	engine, store, repo, p := engineFixture(t)
	p.Nodes = []model.Node{processNode("first", "printf first", "value"), processNode("second", "printf original", "result")}
	p.Edges = []model.Edge{{From: "first", To: "second"}}
	parent := waitRun(t, engine, startPipeline(t, engine, store, repo, p).ID)
	prompt := "printf child-override"
	req := model.ContinuationRequest{CheckpointID: parent.Nodes["second"].InputCheckpointID, StartNodeID: "second", RequestID: model.NewID(), Overrides: model.ContinuationOverrides{Nodes: map[string]model.NodeOverride{"second": {Prompt: &prompt}}}}
	preview, err := engine.PreviewContinuation(context.Background(), parent.ID, req)
	if err != nil {
		t.Fatal(err)
	}
	req.PreviewHash = preview.Hash
	child, err := engine.Continue(context.Background(), parent.ID, req)
	if err != nil {
		t.Fatal(err)
	}
	child = waitRun(t, engine, child.ID)
	inherited := child.Nodes["first"]
	if inherited.InheritedFrom == nil {
		t.Fatal("first was not inherited")
	}
	req = model.ContinuationRequest{CheckpointID: inherited.InputCheckpointID, StartNodeID: "first", RequestID: model.NewID(), Overrides: *child.ContinuationOverrides}
	preview, err = engine.PreviewContinuation(context.Background(), inherited.InheritedFrom.RunID, req)
	if err != nil {
		t.Fatal(err)
	}
	req.PreviewHash = preview.Hash
	next, err := engine.Continue(context.Background(), inherited.InheritedFrom.RunID, req)
	if err != nil {
		t.Fatal(err)
	}
	next = waitRun(t, engine, next.ID)
	if next.Status != "success" || next.Nodes["second"].Outputs["result"] != "child-override" {
		t.Fatalf("child configuration lost on provenance route: %+v", next.Nodes["second"])
	}
}

func TestPausedRunSurvivesRestartAndContinuationUsesSavedState(t *testing.T) {
	engine, store, repo, p := engineFixture(t)
	barrier := &boundaryExecutor{entered: make(chan string, 1), release: make(chan struct{})}
	engine.executors["test-process"] = barrier
	p.Nodes = []model.Node{processNode("first", "printf retained > saved.txt; printf saved", "value"), commandNode("second", "cat saved.txt")}
	p.Edges = []model.Edge{{From: "first", To: "second"}}
	started := startPipeline(t, engine, store, repo, p)
	select {
	case <-barrier.entered:
	case <-time.After(5 * time.Second):
		t.Fatal("attempt never entered")
	}
	if _, err := engine.Pause(started.ID); err != nil {
		t.Fatal(err)
	}
	engine.mu.Lock()
	done := engine.active[started.ID].done
	engine.mu.Unlock()
	close(barrier.release)
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("pause never drained")
	}
	engine.Close()
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := sqlite.OpenStore(filepath.Join(engine.dataDir, "flowline.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	restarted := NewEngine(reopened, engine.dataDir, engine.settingsPath, nil, nil)
	defer restarted.Close()
	parent, err := restarted.Run(started.ID)
	if err != nil {
		t.Fatal(err)
	}
	if parent.Status != "paused" || len(restarted.active) != 0 {
		t.Fatal("paused run resumed automatically")
	}
	req := model.ContinuationRequest{CheckpointID: parent.CheckpointID, StartNodeID: "second", RequestID: model.NewID()}
	preview, err := restarted.PreviewContinuation(context.Background(), parent.ID, req)
	if err != nil {
		t.Fatal(err)
	}
	req.PreviewHash = preview.Hash
	child, err := restarted.Continue(context.Background(), parent.ID, req)
	if err != nil {
		t.Fatal(err)
	}
	result := waitRun(t, restarted, child.ID)
	if result.Status != "success" || result.Nodes["second"].Outputs["stdout"] != "retained" {
		t.Fatalf("restart continuation failed %+v", result.Nodes["second"])
	}
}

func TestContinuationConflictsAreTypedAndNeverDuplicateChild(t *testing.T) {
	engine, store, repo, p := engineFixture(t)
	p.Nodes = []model.Node{processNode("node", "printf original", "result")}
	parent := waitRun(t, engine, startPipeline(t, engine, store, repo, p).ID)
	req := model.ContinuationRequest{CheckpointID: parent.Nodes["node"].InputCheckpointID, StartNodeID: "node", RequestID: model.NewID()}
	preview, err := engine.PreviewContinuation(context.Background(), parent.ID, req)
	if err != nil {
		t.Fatal(err)
	}
	req.PreviewHash = "stale"
	if _, err := engine.Continue(context.Background(), parent.ID, req); !errors.Is(err, sqlite.ErrConflict) {
		t.Fatalf("stale preview error: %v", err)
	}
	runs, err := store.Runs()
	if err != nil {
		t.Fatal(err)
	}
	if len(runs) != 1 {
		t.Fatalf("stale preview created child: %d runs", len(runs))
	}
	req.PreviewHash = preview.Hash
	child, err := engine.Continue(context.Background(), parent.ID, req)
	if err != nil {
		t.Fatal(err)
	}
	if result := waitRun(t, engine, child.ID); result.Status != "success" {
		t.Fatal(result.Error)
	}
	changed := "printf changed"
	req.Overrides = model.ContinuationOverrides{Nodes: map[string]model.NodeOverride{"node": {Prompt: &changed}}}
	if _, err := engine.Continue(context.Background(), parent.ID, req); !errors.Is(err, sqlite.ErrConflict) {
		t.Fatalf("reused request ID error: %v", err)
	}
	runs, err = store.Runs()
	if err != nil {
		t.Fatal(err)
	}
	if len(runs) != 2 {
		t.Fatalf("conflicting request duplicated child: %d runs", len(runs))
	}
}
