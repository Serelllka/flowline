package run

import (
	"context"
	"encoding/json"
	"fmt"
	"path/filepath"
	"testing"

	"flowline/internal/model"
	"flowline/internal/repository/sqlite"
)

type recordingExecutor struct{ store *sqlite.Store }

func (recordingExecutor) Info() model.ExecutorInfo {
	return model.ExecutorInfo{ID: "test-process", Available: true}
}
func (e recordingExecutor) Execute(ctx context.Context, node model.Node, cwd, prompt string, log func(string)) (map[string]string, int, error) {
	request := model.PreparedRequest{Kind: "test", Sequence: 1, Payload: json.RawMessage(`{"round":1}`), CreatedAt: timestamp()}
	for round := 1; round <= 2; round++ {
		request.Sequence = round
		request.Payload[9] = byte('0' + round)
		if err := model.RecordRequest(ctx, request); err != nil {
			return nil, 1, err
		}
		runs, err := e.store.Runs()
		if err != nil {
			return nil, 1, err
		}
		captured := runs[0].Nodes[node.ID].PreparedRequests
		if len(captured) != round {
			return nil, 1, fmt.Errorf("outbound would precede persisted request")
		}
	}
	request.Payload[9] = '9'
	return map[string]string{"result": "done"}, 0, nil
}
func TestPreparedRequestsPersistEveryRoundBeforeIO(t *testing.T) {
	engine, store, repo, p := engineFixture(t)
	engine.executors["test-process"] = recordingExecutor{store: store}
	p.Nodes = []model.Node{processNode("node", "run", "result")}
	result := waitRun(t, engine, startPipeline(t, engine, store, repo, p).ID)
	if result.Status != "success" {
		t.Fatalf("request recording failed %s %+v", result.Error, result.Nodes["node"])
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
	persisted, err := reopened.Attempt(result.ID, result.Nodes["node"].AttemptID)
	if err != nil {
		t.Fatal(err)
	}
	if len(persisted.PreparedRequests) != 2 || string(persisted.PreparedRequests[0].Payload) != `{"round":1}` || string(persisted.PreparedRequests[1].Payload) != `{"round":2}` {
		t.Fatalf("lost or aliased request rounds: %+v", persisted.PreparedRequests)
	}
	if persisted.PreparedRequest.Sequence != 2 {
		t.Fatal("latest compatibility field missing")
	}
}
