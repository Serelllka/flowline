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

func conditionNode(id, input string) model.Node {
	return model.Node{ID: id, Type: "condition", Name: id, InputJSON: &input, MaxIterations: 3, Outputs: []model.Output{{ID: id + "-yes", Name: "yes"}, {ID: id + "-no", Name: "no"}}}
}

func TestConditionRoutesBothBranchesAndJoinsOnlyActiveInputs(t *testing.T) {
	for _, branch := range []string{"yes", "no"} {
		t.Run(branch, func(t *testing.T) {
			engine, store, repo, p := engineFixture(t)
			engine.executors = nil
			value := "false"
			if branch == "yes" {
				value = "true"
			}
			p.Nodes = []model.Node{
				commandNode("join", "cat; test -f selected.txt"),
				commandNode("yes-tail", ":"),
				commandNode("no-tail", ":"),
				commandNode("yes", "printf yes > selected.txt"),
				commandNode("no", "printf no > selected.txt"),
				conditionNode("choice", "{{source.stdout}}"),
				commandNode("source", "printf '{\"result\":"+value+"}'"),
			}
			p.Edges = []model.Edge{
				{From: "source", To: "choice"}, {From: "choice", To: "yes", Branch: "yes"}, {From: "choice", To: "no", Branch: "no"},
				{From: "yes", To: "yes-tail"}, {From: "no", To: "no-tail"}, {From: "yes-tail", To: "join"}, {From: "no-tail", To: "join"},
				// An ordinary data input must not enable the unselected branch.
				{From: "source", To: "yes"}, {From: "source", To: "no"},
			}

			started := startPipeline(t, engine, store, repo, p)
			result := waitRun(t, engine, started.ID)
			other := "yes"
			if branch == "yes" {
				other = "no"
			}
			if result.Status != "success" || result.Nodes["choice"].Branch != branch || result.Nodes[branch].Status != "success" || result.Nodes[other].SkipReason != "branch" || result.Nodes[other+"-tail"].Status != "skipped" || result.Nodes["join"].Status != "success" {
				t.Fatalf("routing failed: %+v nodes=%+v", result, result.Nodes)
			}
			var input struct{ Predecessors map[string]map[string]string }
			if err := json.Unmarshal(result.Nodes["join"].InputJSON, &input); err != nil || len(input.Predecessors) != 1 || input.Predecessors[branch+"-tail"] == nil {
				t.Fatalf("join included unselected inputs: %s %v", result.Nodes["join"].InputJSON, err)
			}
			if data, err := os.ReadFile(filepath.Join(result.Nodes["join"].Worktree, "selected.txt")); err != nil || string(data) != branch {
				t.Fatalf("wrong branch Git ancestry: %q %v", data, err)
			}
			persisted, err := store.Run(result.ID)
			if err != nil || persisted.Nodes["choice"].Branch != branch || persisted.Nodes[other].SkipReason != "branch" || !json.Valid(persisted.Nodes["choice"].InputJSON) {
				t.Fatal("branch history did not persist", err)
			}
		})
	}
}

func conditionLoopPipeline(p *model.Pipeline) {
	dev := commandNode("dev", "cat > input.json\nn=0; if [ -f count ]; then n=$(cat count); fi\nprintf '%s' $((n+1)) > count\nif [ \"$(cat count)\" -ge 2 ]; then printf '{\"result\":true}'; else printf '{\"result\":false}'; fi")
	dev.InputJSON = inputText(`{"iteration":"{{loop_iteration}}","feedback":"{{loop_feedback}}"}`)
	p.Nodes = []model.Node{commandNode("after", "test \"$(cat count)\" -eq 2; printf done"), conditionNode("choice", "{{dev.stdout}}"), dev, textNode("task", "unchanged")}
	p.Edges = []model.Edge{{From: "task", To: "dev"}, {From: "dev", To: "choice"}, {From: "choice", To: "dev", Branch: "no", Loop: true}, {From: "choice", To: "after", Branch: "yes"}}
}

func TestConditionRepeatCarriesChangesHistoryAndFeedback(t *testing.T) {
	engine, store, repo, p := engineFixture(t)
	conditionLoopPipeline(&p)
	started := startPipeline(t, engine, store, repo, p)
	result := waitRun(t, engine, started.ID)
	if result.Status != "success" || result.Iteration != 2 || result.Nodes["choice"].Branch != "yes" || result.Nodes["after"].Status != "success" {
		for id, state := range result.Nodes {
			t.Logf("%s: %+v", id, state)
		}
		t.Fatalf("repeat failed: %+v", result)
	}
	for _, id := range []string{"dev", "choice"} {
		if len(result.Attempts[id]) != 1 || result.Attempts[id][0].Iteration != 1 || result.Nodes[id].Iteration != 2 || result.Attempts[id][0].Worktree == result.Nodes[id].Worktree {
			t.Fatalf("history lost: %s %+v", id, result.Attempts[id])
		}
	}
	if result.Attempts["choice"][0].Branch != "no" || result.Nodes["task"].Iteration != 0 || len(result.Attempts["after"]) != 0 {
		t.Fatal("incorrect repeated region")
	}
	var input struct{ Data map[string]string }
	if err := json.Unmarshal(result.Nodes["dev"].InputJSON, &input); err != nil || input.Data["iteration"] != "2" || !strings.Contains(input.Data["feedback"], "dev.stdout") {
		t.Fatalf("feedback not carried: %s %v", result.Nodes["dev"].InputJSON, err)
	}
	persisted, err := store.Run(result.ID)
	if err != nil || persisted.Attempts["choice"][0].Branch != "no" || persisted.Snapshot.Edges[2].Branch != "no" || !persisted.Snapshot.Edges[2].Loop {
		t.Fatal("saved repeat history lost", err)
	}
}

func TestConditionRepeatCapAndInvalidInputFail(t *testing.T) {
	for _, invalid := range []bool{false, true} {
		t.Run(map[bool]string{false: "cap", true: "invalid JSON boolean"}[invalid], func(t *testing.T) {
			engine, store, repo, p := engineFixture(t)
			conditionLoopPipeline(&p)
			p.Nodes[1].MaxIterations = 1
			if invalid {
				p.Nodes[2].Command = "printf '{\"result\":\"true\"}'"
			}
			started := startPipeline(t, engine, store, repo, p)
			result := waitRun(t, engine, started.ID)
			if result.Status != "error" || result.Nodes["choice"].Status != map[bool]string{true: "error", false: "success"}[invalid] || result.Nodes["after"].Status != "skipped" || result.Iteration != 1 {
				t.Fatalf("condition error hidden: %+v choice=%+v", result, result.Nodes["choice"])
			}
			if !invalid && (!strings.Contains(result.Error, "Лимит попыток") || len(result.ControlOutcomes) == 0 || result.ControlOutcomes[len(result.ControlOutcomes)-1].Kind != "scheduler_error") {
				t.Fatal(result.Nodes["choice"].Error)
			}
		})
	}
}

func TestConditionMissingInactiveReferenceFailsInsteadOfUsingStaleValue(t *testing.T) {
	engine, store, repo, p := engineFixture(t)
	p.Nodes = []model.Node{conditionNode("choice", `{"result":true}`), commandNode("yes", "printf active"), commandNode("no", "printf inactive"), commandNode("join", "cat")}
	p.Nodes[3].InputJSON = inputText(`{"wrong":"{{no.stdout}}"}`)
	p.Edges = []model.Edge{{From: "choice", To: "yes", Branch: "yes"}, {From: "choice", To: "no", Branch: "no"}, {From: "yes", To: "join"}, {From: "no", To: "join"}}
	started := startPipeline(t, engine, store, repo, p)
	result := waitRun(t, engine, started.ID)
	if result.Status != "error" || result.Nodes["join"].Status != "error" || !strings.Contains(result.Nodes["join"].Error, "no.stdout") {
		t.Fatalf("inactive reference accepted: %+v", result.Nodes["join"])
	}
}

func TestConditionRepeatCancellation(t *testing.T) {
	engine, store, repo, p := engineFixture(t)
	conditionLoopPipeline(&p)
	p.Nodes[2].Command = "cat > input.json\nif [ -f count ]; then echo waiting; sleep 60; else printf 1 > count; printf '{\"result\":false}'; fi"
	started := startPipeline(t, engine, store, repo, p)
	deadline := time.Now().Add(5 * time.Second)
	ready := false
	for time.Now().Before(deadline) {
		current, err := engine.Run(started.ID)
		if err != nil {
			t.Fatal(err)
		}
		if current.Iteration == 2 && strings.Contains(current.Nodes["dev"].Logs, "waiting") {
			ready = true
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if !ready {
		t.Fatal("second iteration never started")
	}
	result, err := engine.Cancel(started.ID)
	if err != nil || result.Status != "cancelled" || result.Nodes["dev"].Status != "cancelled" || len(result.Attempts["choice"]) != 1 {
		t.Fatalf("cancel failed: %+v %v", result, err)
	}
}

func TestConditionRepeatWaitsForSkippedPathAncestorsBeforeReset(t *testing.T) {
	engine, store, repo, p := engineFixture(t)
	conditionLoopPipeline(&p)
	p.Nodes = append(p.Nodes, commandNode("blocked", "exit 99"), conditionNode("inner", `{"result":false}`), commandNode("slow", "echo waiting; sleep 0.35"))
	p.Edges = append(p.Edges,
		model.Edge{From: "dev", To: "inner"},
		model.Edge{From: "dev", To: "slow"},
		model.Edge{From: "inner", To: "blocked", Branch: "yes"},
		model.Edge{From: "slow", To: "blocked"},
		model.Edge{From: "blocked", To: "choice"},
	)
	started := startPipeline(t, engine, store, repo, p)
	result := waitRun(t, engine, started.ID)
	if result.Status != "success" || result.Nodes["after"].Status != "success" || result.Nodes["blocked"].SkipReason != "branch" || len(result.Attempts["slow"]) != 1 {
		for id, state := range result.Nodes {
			t.Logf("%s: %+v", id, state)
		}
		t.Fatalf("repeat leaked a branch or reset a running node: %+v", result)
	}
	if result.Attempts["slow"][0].FinishedAt > result.Nodes["dev"].StartedAt || result.Attempts["slow"][0].Status != "success" {
		t.Fatal("new attempt started before old attempt work finished")
	}
}

func TestConditionDisjointLoopsKeepOwnFeedback(t *testing.T) {
	engine, store, repo, p := engineFixture(t)
	for _, name := range []string{"left", "right"} {
		dev := commandNode(name, "cat > "+name+"-input.json\nn=0; if [ -f "+name+"-count ]; then n=$(cat "+name+"-count); fi\nprintf '%s' $((n+1)) > "+name+"-count\nif [ \"$(cat "+name+"-count)\" -eq 2 ]; then printf '{\"result\":true}'; else printf '{\"result\":false}'; fi")
		dev.InputJSON = inputText(`{"feedback":"{{loop_feedback}}"}`)
		p.Nodes = append(p.Nodes, dev, conditionNode(name+"-choice", "{{"+name+".stdout}}"))
		p.Edges = append(p.Edges, model.Edge{From: name, To: name + "-choice"}, model.Edge{From: name + "-choice", To: name, Branch: "no", Loop: true})
	}
	started := startPipeline(t, engine, store, repo, p)
	result := waitRun(t, engine, started.ID)
	if result.Status != "success" {
		t.Fatalf("disjoint loops failed: %+v", result)
	}
	for _, name := range []string{"left", "right"} {
		feedback := result.Nodes[name].Inputs["loop_feedback"]
		if result.Nodes[name].Iteration != 2 || !strings.Contains(feedback, name+".stdout") || len(result.Attempts[name]) != 1 {
			t.Fatalf("loop context leaked: %s %+v", name, result.Nodes[name])
		}
	}
}

func TestConditionRepeatDoesNotHideErrorOnSkippedPathAncestor(t *testing.T) {
	engine, store, repo, p := engineFixture(t)
	conditionLoopPipeline(&p)
	p.Nodes = append(p.Nodes, commandNode("blocked", ":"), conditionNode("inner", `{"result":false}`), commandNode("slow", "sleep 0.25; exit 7"))
	p.Edges = append(p.Edges,
		model.Edge{From: "dev", To: "inner"}, model.Edge{From: "dev", To: "slow"},
		model.Edge{From: "inner", To: "blocked", Branch: "yes"}, model.Edge{From: "slow", To: "blocked"}, model.Edge{From: "blocked", To: "choice"},
	)
	started := startPipeline(t, engine, store, repo, p)
	result := waitRun(t, engine, started.ID)
	if result.Status != "error" || result.Iteration != 1 || len(result.Attempts["slow"]) != 0 || result.Nodes["slow"].Status != "error" || result.Nodes["after"].Status != "skipped" {
		t.Fatalf("failed loop body was retried: %+v slow=%+v", result, result.Nodes["slow"])
	}
}

func TestConditionRepeatWithoutExitProcessesLateBranchSkips(t *testing.T) {
	engine, store, repo, p := engineFixture(t)
	// The controller can complete while slow-tail still waits for the skip of
	// slow-head to propagate. There is no exit consumer to keep pending true.
	p.Nodes = []model.Node{
		commandNode("slow-tail", ":"), commandNode("blocked", ":"),
		conditionNode("choice", `{"result":false}`), commandNode("slow-head", ":"),
		conditionNode("inner", `{"result":false}`), commandNode("dev", ":"),
	}
	p.Edges = []model.Edge{
		{From: "dev", To: "choice"}, {From: "dev", To: "inner"},
		{From: "inner", To: "blocked", Branch: "yes"}, {From: "inner", To: "slow-head", Branch: "yes"},
		{From: "slow-head", To: "slow-tail"}, {From: "slow-tail", To: "blocked"}, {From: "blocked", To: "choice"},
		{From: "choice", To: "dev", Branch: "no", Loop: true},
	}
	started := startPipeline(t, engine, store, repo, p)
	result := waitRun(t, engine, started.ID)
	if result.Status != "error" || result.Iteration != 3 || len(result.Attempts["choice"]) != 2 || !strings.Contains(result.Error, "Лимит попыток") {
		t.Fatalf("pending repeat finalized early: status=%s iteration=%d attempts=%d condition=%+v", result.Status, result.Iteration, len(result.Attempts["choice"]), result.Nodes["choice"])
	}
	for _, id := range []string{"slow-head", "slow-tail", "blocked"} {
		if result.Nodes[id].Status != "skipped" || result.Nodes[id].SkipReason != "branch" || len(result.Attempts[id]) != 2 {
			t.Fatalf("branch skip history lost: %s %+v", id, result.Nodes[id])
		}
	}
}

func TestConditionComparesRealCMDOutput(t *testing.T) {
	engine, store, repo, p := engineFixture(t)
	p.Nodes = []model.Node{
		commandNode("source", "echo OK"),
		conditionNode("choice", `{"source":"{{source.stdout}}","operator":"eq","value":"OK"}`),
		commandNode("yes", "echo passed"),
		commandNode("no", "exit 1"),
	}
	p.Edges = []model.Edge{{From: "source", To: "choice"}, {From: "choice", To: "yes", Branch: "yes"}, {From: "choice", To: "no", Branch: "no"}}
	started := startPipeline(t, engine, store, repo, p)
	result := waitRun(t, engine, started.ID)
	if result.Status != "success" || result.Nodes["choice"].Branch != "yes" || result.Nodes["yes"].Status != "success" || result.Nodes["no"].Status != "skipped" {
		t.Fatalf("unexpected routing: %+v", result)
	}

	saved, err := store.Run(started.ID)
	if err != nil || !strings.Contains(string(saved.Nodes["choice"].InputJSON), `"OK\n"`) || *saved.Snapshot.Nodes[1].InputJSON != *p.Nodes[1].InputJSON {
		t.Fatalf("unexpected history: %+v, %v", saved, err)
	}
}
