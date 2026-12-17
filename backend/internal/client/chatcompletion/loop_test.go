package chatcompletion

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"flowline/internal/model"
)

func apiLoopCheck() (model.Node, model.LoopConfig) {
	node := model.Node{ID: "tester", Name: "Tester", Outputs: []model.Output{{ID: "verdict-id", Name: "decision"}, {ID: "feedback-id", Name: "findings"}}}
	loop := model.LoopConfig{StartNodeID: "developer", EndNodeID: node.ID, VerdictOutputID: "verdict-id", FeedbackOutputID: "feedback-id", MaxIterations: 3}

	return node, loop
}

func TestAPIConfiguredCheckerReportsFailedChecksAsReworkOnly(t *testing.T) {
	for _, scenario := range []struct {
		name, verdict, feedback string
		configured, accepted    bool
	}{
		{"configured REWORK", "REWORK", "Fix the failing tests", true, true},
		{"trimmed REWORK", " REWORK\n", "Fix the failing tests", true, true},
		{"normal block REWORK", "REWORK", "Fix the failing tests", false, false},
		{"configured false OK", "OK", "Everything passed", true, false},
		{"normal false OK", "OK", "Everything passed", false, false},
		{"configured unknown verdict", "probably REWORK", "Fix it", true, false},
		{"configured empty feedback", "REWORK", " \n", true, false},
	} {
		t.Run(scenario.name, func(t *testing.T) {
			node, loop := apiLoopCheck()
			requests := 0
			const arguments = `{"argv":["/bin/sh","-c","printf 'test failed' >&2; exit 7"]}`
			executor := apiTestExecutor(t, func(request *http.Request) (*http.Response, error) {
				requests++
				if requests == 1 {
					message := apiMessage{Role: "assistant", ToolCalls: []apiToolCall{apiTestCall("check", "run_check", arguments)}}

					return apiTestResponse(request, 200, apiTestChoice(t, message, "tool_calls")), nil
				}

				content, _ := json.Marshal(map[string]string{"decision": scenario.verdict, "findings": scenario.feedback})

				return apiTestResponse(request, 200, apiTestChoice(t, apiMessage{Role: "assistant", Content: string(content)}, "stop")), nil
			})

			var outputs map[string]string
			var code int
			var err error
			if scenario.configured {
				outputs, code, err = executor.ExecuteCheck(context.Background(), node, t.TempDir(), "Run tests", loop, nil)
			} else {
				outputs, code, err = executor.Execute(context.Background(), node, t.TempDir(), "Run tests", nil)
			}

			if requests != 2 {
				t.Fatalf("wrong request count: %d", requests)
			}
			if !scenario.accepted {
				if err == nil || code == 0 || outputs != nil {
					t.Fatalf("failed checks accepted: %v code=%d err=%v", outputs, code, err)
				}
				return
			}

			if err != nil || code != 0 || outputs["decision"] != scenario.verdict || !strings.HasPrefix(outputs["findings"], scenario.feedback+"\n\n") || !strings.Contains(outputs["findings"], checkIdentity(arguments)) || !strings.Contains(outputs["findings"], "Незавершённые проверки Flowline") {
				t.Fatalf("configured renamed outputs lost factual failure: %v code=%d err=%v", outputs, code, err)
			}
		})
	}
}

func TestAPICheckerRejectsInvalidBindingAndTransportFailure(t *testing.T) {
	node, loop := apiLoopCheck()
	requests := 0
	executor := apiTestExecutor(t, func(request *http.Request) (*http.Response, error) {
		requests++

		return apiTestResponse(request, 401, "unauthorized"), nil
	})

	invalid := loop
	invalid.VerdictOutputID = "missing"
	if _, code, err := executor.ExecuteCheck(context.Background(), node, t.TempDir(), "Run tests", invalid, nil); err == nil || code == 0 || requests != 0 {
		t.Fatalf("invalid stable output binding reached API: code=%d err=%v calls=%d", code, err, requests)
	}

	outputs, code, err := executor.ExecuteCheck(context.Background(), node, t.TempDir(), "Run tests", loop, nil)
	if err == nil || code != 401 || outputs != nil || requests != 1 {
		t.Fatalf("auth failure was converted to a review result: outputs=%v code=%d err=%v", outputs, code, err)
	}
}
