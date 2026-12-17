package run

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"flowline/internal/model"
)

func configureLoop(p *model.Pipeline, checkScript string) {
	dev := commandNode("dev", "cat > input.json\nn=0; if [ -f count ]; then n=$(cat count); fi\nprintf '%s' $((n+1)) > count\nprintf changes")
	dev.InputJSON = inputText(`{"iteration":"{{loop_iteration}}","feedback":"{{loop_feedback}}"}`)
	p.Nodes = []model.Node{
		commandNode("after", "test \"$(cat count)\" -eq 2\nprintf published"),
		commandNode("check", checkScript),
		dev,
		textNode("task", "Task stays unchanged"),
	}
	p.Edges = []model.Edge{{From: "task", To: "dev"}, {From: "dev", To: "check"}, {From: "check", To: "after"}}
	p.Loop = &model.LoopConfig{StartNodeID: "dev", EndNodeID: "check", VerdictOutputID: "check-out", FeedbackOutputID: "check-err", MaxIterations: 3}
}

const retryThenOK = "if [ \"$(cat count)\" -lt 2 ]; then printf REWORK; printf 'Fix the failing test' >&2; else printf OK; fi"

func TestLoopRetriesCarryFeedbackChangesAndImmutableHistory(t *testing.T) {
	engine, store, repo, p := engineFixture(t)
	configureLoop(&p, retryThenOK)
	if err := os.WriteFile(filepath.Join(repo.Path, "base.txt"), []byte("user changes"), 0600); err != nil {
		t.Fatal(err)
	}

	started := startPipeline(t, engine, store, repo, p)
	result := waitRun(t, engine, started.ID)
	if result.Status != "success" || result.Iteration != 2 || result.Nodes["after"].Status != "success" || result.Nodes["check"].Outputs["stdout"] != "OK" {
		t.Fatalf("loop did not approve second attempt: %+v", result)
	}

	for _, id := range []string{"dev", "check"} {
		attempts := result.Attempts[id]
		if len(attempts) != 1 || attempts[0].Iteration != 1 || result.Nodes[id].Iteration != 2 || attempts[0].Status != "success" || attempts[0].Worktree == result.Nodes[id].Worktree {
			t.Fatalf("lost attempt history for %s: %+v", id, attempts)
		}
	}
	if result.Nodes["task"].Iteration != 0 || len(result.Attempts["task"]) != 0 || result.Nodes["after"].Iteration != 0 || len(result.Attempts["after"]) != 0 {
		t.Fatal("nodes outside loop were retried")
	}

	var input struct{ Data map[string]string }
	if err := json.Unmarshal(result.Nodes["dev"].InputJSON, &input); err != nil || input.Data["iteration"] != "2" || input.Data["feedback"] != "Fix the failing test" {
		t.Fatalf("developer did not receive feedback: %s %v", result.Nodes["dev"].InputJSON, err)
	}
	if contents, err := os.ReadFile(filepath.Join(result.Nodes["dev"].Worktree, "count")); err != nil || string(contents) != "2" {
		t.Fatalf("Git changes were not carried: %q %v", contents, err)
	}
	if contents, err := os.ReadFile(filepath.Join(repo.Path, "base.txt")); err != nil || string(contents) != "user changes" {
		t.Fatalf("user changes were altered: %q %v", contents, err)
	}

	p.Loop.MaxIterations = 1
	if err := store.SavePipeline(p); err != nil {
		t.Fatal(err)
	}
	persisted, err := store.Run(result.ID)
	if err != nil || persisted.Snapshot.Loop.MaxIterations != 3 || persisted.Attempts["check"][0].Outputs["stdout"] != "REWORK" || persisted.Nodes["dev"].Inputs["loop_feedback"] != "Fix the failing test" {
		t.Fatalf("history changed or was not saved: %+v %v", persisted, err)
	}
}

func TestLoopStopsOnCapInvalidVerdictAndExecutorError(t *testing.T) {
	for _, scenario := range []struct {
		name, script, want string
		iterations         int
	}{
		{"cap", "printf REWORK; printf fix >&2", "Лимит попыток", 2},
		{"invalid", "printf 'probably OK'; printf details >&2", "Некорректный вердикт", 1},
		{"empty feedback", "printf REWORK", "без замечаний", 1},
		{"executor failure", "printf REWORK; printf failure >&2; exit 7", "exit 7", 1},
	} {
		t.Run(scenario.name, func(t *testing.T) {
			engine, store, repo, p := engineFixture(t)
			configureLoop(&p, scenario.script)
			p.Loop.MaxIterations = 2

			started := startPipeline(t, engine, store, repo, p)
			result := waitRun(t, engine, started.ID)
			wantStatus, errorMessage := "error", result.Nodes["check"].Error
			if scenario.name == "cap" {
				wantStatus, errorMessage = "success", result.Error
				if len(result.ControlOutcomes) == 0 || result.ControlOutcomes[len(result.ControlOutcomes)-1].Kind != "scheduler_error" {
					t.Fatal("missing scheduler outcome")
				}
			}
			if result.Status != "error" || result.Iteration != scenario.iterations || result.Nodes["check"].Status != wantStatus || !strings.Contains(errorMessage, scenario.want) || result.Nodes["after"].Status != "skipped" || len(result.Attempts["dev"]) != scenario.iterations-1 {
				t.Fatalf("unexpected loop failure: %+v check=%+v", result, result.Nodes["check"])
			}
		})
	}
}

func TestLoopRepeatsForkJoinAndKeepsParallelBranches(t *testing.T) {
	engine, store, repo, p := engineFixture(t)
	configureLoop(&p, "test -f left.txt; test -f right.txt; "+retryThenOK)
	for _, id := range []string{"left", "right"} {
		p.Nodes = append(p.Nodes, commandNode(id, "sleep 0.2; cat count > "+id+".txt"))
		p.Edges = append(p.Edges, model.Edge{From: "dev", To: id}, model.Edge{From: id, To: "check"})
	}

	started := startPipeline(t, engine, store, repo, p)
	result := waitRun(t, engine, started.ID)
	if result.Status != "success" {
		for id, node := range result.Nodes {
			t.Logf("%s: %+v", id, node)
		}
		t.Fatalf("fork/join retry failed: %+v", result)
	}
	for _, id := range []string{"left", "right"} {
		if len(result.Attempts[id]) != 1 || result.Nodes[id].Iteration != 2 {
			t.Fatalf("branch not repeated: %s", id)
		}
		if data, err := os.ReadFile(filepath.Join(result.Nodes["after"].Worktree, id+".txt")); err != nil || string(data) != "2" {
			t.Fatalf("second-attempt branch changes lost: %q %v", data, err)
		}
	}
	left, right := result.Nodes["left"], result.Nodes["right"]
	if left.StartedAt >= right.FinishedAt || right.StartedAt >= left.FinishedAt {
		t.Fatal("loop branches did not overlap")
	}
}

func TestLoopCancellationKeepsEarlierAttemptWithoutRetry(t *testing.T) {
	engine, store, repo, p := engineFixture(t)
	configureLoop(&p, "if [ \"$(cat count)\" -eq 1 ]; then printf REWORK; printf fix >&2; else echo waiting; sleep 60; printf OK; fi")
	started := startPipeline(t, engine, store, repo, p)
	deadline := time.Now().Add(5 * time.Second)
	ready := false
	for time.Now().Before(deadline) {
		current, err := engine.Run(started.ID)
		if err != nil {
			t.Fatal(err)
		}
		if current.Iteration == 2 && strings.Contains(current.Nodes["check"].Logs, "waiting") {
			ready = true
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if !ready {
		t.Fatal("second attempt did not start")
	}

	result, err := engine.Cancel(started.ID)
	if err != nil || result.Status != "cancelled" || result.Iteration != 2 || result.Nodes["check"].Status != "cancelled" || result.Nodes["after"].Status != "cancelled" || len(result.Attempts["check"]) != 1 {
		t.Fatalf("cancel lost attempt history or retried: %+v %v", result, err)
	}
}

func TestLoopApprovalOnFirstAttemptDoesNotRepeat(t *testing.T) {
	engine, store, repo, p := engineFixture(t)
	configureLoop(&p, "printf OK")
	p.Nodes[0].Command = "test \"$(cat count)\" -eq 1; printf approved"

	started := startPipeline(t, engine, store, repo, p)
	result := waitRun(t, engine, started.ID)
	if result.Status != "success" || result.Iteration != 1 || len(result.Attempts) != 0 || result.Nodes["after"].Outputs["stdout"] != "approved" {
		t.Fatalf("first approval repeated the body: status=%s iteration=%d attempts=%v", result.Status, result.Iteration, result.Attempts)
	}
}

func TestLoopFeedbackReachesActualAIPrompt(t *testing.T) {
	engine, store, repo, p := engineFixture(t)
	configureLoop(&p, retryThenOK)
	p.Nodes[2] = processNode("dev", "printf '%s\\n' '{{loop_iteration}}' '{{loop_feedback}}' > feedback.txt\nn=0; if [ -f count ]; then n=$(cat count); fi\nprintf '%s' $((n+1)) > count\nprintf changes", "changes")

	started := startPipeline(t, engine, store, repo, p)
	result := waitRun(t, engine, started.ID)
	if result.Status != "success" || result.Iteration != 2 {
		t.Fatalf("AI loop failed: status=%s error=%s", result.Status, result.Nodes["dev"].Error)
	}

	data, err := os.ReadFile(filepath.Join(result.Nodes["dev"].Worktree, "feedback.txt"))
	if err != nil || string(data) != "2\nFix the failing test\n" || !strings.Contains(result.Nodes["dev"].Prompt, "Fix the failing test") || strings.Contains(result.Attempts["dev"][0].Prompt, "Fix the failing test") {
		t.Fatalf("feedback did not reach executor or rewrote prior prompt: %q %v", data, err)
	}
}
