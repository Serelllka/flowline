package run

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"testing"

	"flowline/internal/cli/process"
	"flowline/internal/model"
)

type policyExecutor struct{}

func (policyExecutor) Info() model.ExecutorInfo {
	return model.ExecutorInfo{ID: "checker", Available: true}
}
func (policyExecutor) Execute(context.Context, model.Node, string, string, func(string)) (map[string]string, int, error) {
	return nil, 1, fmt.Errorf("generic execution used instead of check policy")
}
func (policyExecutor) ExecutePolicyCheck(ctx context.Context, node model.Node, cwd, prompt string, policy model.CheckPolicy, log func(string)) (map[string]string, int, error) {
	_, code, err := process.RunProcess(ctx, []string{"/bin/sh", "-c", "test \"$(cat count)\" -ge 2"}, cwd, "", log)
	if code == 1 {
		return map[string]string{"decision": `{"result":false}`, "feedback": "actual test failed"}, 0, nil
	}
	if err != nil {
		return nil, code, err
	}
	return map[string]string{"decision": `{"result":true}`, "feedback": ""}, 0, nil
}
func TestGenericCheckPolicyDrivesConditionRepeat(t *testing.T) {
	engine, store, repo, p := engineFixture(t)
	engine.executors["checker"] = policyExecutor{}
	check := model.Node{ID: "check", Name: "Check", Type: "ai", Executor: "checker", Prompt: "Run tests", Outputs: []model.Output{{ID: "decision", Name: "decision"}, {ID: "feedback", Name: "feedback"}}, CheckPolicy: &model.CheckPolicy{DecisionOutputID: "decision", FeedbackOutputID: "feedback"}}
	choice := conditionNode("choice", "{{check.decision}}")
	choice.MaxIterations = 3
	p.Nodes = []model.Node{commandNode("dev", "n=0; if [ -f count ]; then n=$(cat count); fi; printf '%s' $((n+1)) > count"), check, choice, commandNode("done", "cat count")}
	p.Edges = []model.Edge{{From: "dev", To: "check"}, {From: "check", To: "choice"}, {From: "choice", To: "dev", Branch: "no", Loop: true}, {From: "choice", To: "done", Branch: "yes"}}
	result := waitRun(t, engine, startPipeline(t, engine, store, repo, p).ID)
	if result.Status != "success" || result.Iteration != 2 || result.Nodes["choice"].Branch != "yes" {
		t.Fatalf("generic policy loop: %s %s %+v", result.Status, result.Error, result.Nodes["check"])
	}
	if result.Attempts["check"][0].Status != "success" || result.Attempts["check"][0].Outputs["decision"] != `{"result":false}` {
		t.Fatal("failed test was not recorded as completed negative review")
	}
	data, err := os.ReadFile(filepath.Join(result.Nodes["done"].Worktree, "count"))
	if err != nil || string(data) != "2" {
		t.Fatal("second revision missing", string(data), err)
	}
}

func TestGenericCheckPolicyRejectsInvalidDecisionBeforeSuccess(t *testing.T) {
	node := model.Node{Outputs: []model.Output{{ID: "decision", Name: "decision"}, {ID: "feedback", Name: "feedback"}}, CheckPolicy: &model.CheckPolicy{DecisionOutputID: "decision", FeedbackOutputID: "feedback"}}
	for _, decision := range []string{`null`, `{"result":"false"}`, `{"result":0}`, `{"other":true}`, `{"result":false}`} {
		if err := validateCheck(model.Run{}, node, map[string]string{"decision": decision, "feedback": ""}); err == nil {
			t.Fatalf("accepted decision %s", decision)
		}
	}
	if err := validateCheck(model.Run{}, node, map[string]string{"decision": `{"result":false}`, "feedback": "failure details"}); err != nil {
		t.Fatal(err)
	}
}
