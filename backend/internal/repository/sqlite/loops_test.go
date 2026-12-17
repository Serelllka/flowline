package sqlite

import (
	"encoding/json"
	"path/filepath"
	"reflect"
	"testing"

	"flowline/internal/model"
)

func TestLoopRecoveryPreservesAttemptsAndImmutableConfiguration(t *testing.T) {
	path := filepath.Join(t.TempDir(), "flowline.db")
	store := openTestStore(t, path)
	run := testRun()
	run.Snapshot.Nodes[1].Outputs = []model.Output{{ID: "verdict", Name: "verdict"}, {ID: "feedback", Name: "feedback"}}
	run.Snapshot.Loop = &model.LoopConfig{StartNodeID: "dev", EndNodeID: "review", VerdictOutputID: "verdict", FeedbackOutputID: "feedback", MaxIterations: 3}
	run.Iteration, run.LoopFeedback = 2, "Fix the failing check"
	run.Nodes["dev"].Iteration, run.Nodes["review"].Iteration = 2, 2
	run.Attempts = map[string][]*model.NodeRun{
		"dev":    {{NodeID: "dev", Iteration: 1, Status: "success", Prompt: "Original task", Logs: "first log", Worktree: "/tmp/attempt-1", Commit: "first-commit", InputJSON: json.RawMessage(`{"large":9007199254740993}`), Outputs: map[string]string{"changes": "first changes"}}},
		"review": {{NodeID: "review", Iteration: 1, Status: "success", Outputs: map[string]string{"verdict": "REWORK", "feedback": run.LoopFeedback}}},
	}
	if err := store.SavePipeline(run.Snapshot); err != nil {
		t.Fatal(err)
	}
	if err := store.SaveRun(run); err != nil {
		t.Fatal(err)
	}
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}

	store = openTestStore(t, path)
	if err := store.RecoverRuns(); err != nil {
		t.Fatal(err)
	}
	recovered, err := store.Run(run.ID)
	if err != nil {
		t.Fatal(err)
	}

	if recovered.Status != "interrupted" || recovered.Nodes["dev"].Status != "interrupted" || recovered.Nodes["review"].Status != "skipped" || recovered.Iteration != 2 || recovered.LoopFeedback != run.LoopFeedback {
		t.Fatalf("unfinished loop was not recovered: %+v", recovered)
	}
	if !reflect.DeepEqual(recovered.Attempts, run.Attempts) || !reflect.DeepEqual(recovered.Snapshot, run.Snapshot) {
		t.Fatal("recovery changed archived attempts or the original loop")
	}

	pipeline, err := store.Pipeline(run.PipelineID)
	if err != nil {
		t.Fatal(err)
	}
	pipeline.Loop.MaxIterations = 5
	if err := store.SavePipeline(pipeline); err != nil {
		t.Fatal(err)
	}
	persisted, err := store.Run(run.ID)
	if err != nil || !reflect.DeepEqual(persisted, recovered) {
		t.Fatal("editing loop settings changed historical attempts")
	}

	recovered.Snapshot.Loop.MaxIterations = 5
	if err := store.SaveRun(recovered); err == nil {
		t.Fatal("run snapshot accepted edited loop settings")
	}
}
