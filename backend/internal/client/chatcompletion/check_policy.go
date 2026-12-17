package chatcompletion

import (
	"context"
	"encoding/json"
	"errors"
	"strings"

	"flowline/internal/model"
)

type checkerPolicy struct {
	decision string
	feedback string
	legacy   bool
}

func (e *Executor) ExecutePolicyCheck(ctx context.Context, node model.Node, cwd, prompt string, policy model.CheckPolicy, log func(string)) (map[string]string, int, error) {
	check := &checkerPolicy{}
	for _, output := range node.Outputs {
		if output.ID == policy.DecisionOutputID {
			check.decision = output.Name
		}
		if output.ID == policy.FeedbackOutputID {
			check.feedback = output.Name
		}
	}
	if check.decision == "" || check.feedback == "" || check.decision == check.feedback {
		return nil, -1, errors.New("проверяющему блоку нужны разные выходы решения и замечаний")
	}

	return e.execute(ctx, node, cwd, prompt, check, log)
}

func (p *checkerPolicy) negative(outputs map[string]string) (bool, error) {
	decision := strings.TrimSpace(outputs[p.decision])
	negative := false
	if p.legacy {
		if decision != "OK" && decision != "REWORK" {
			return false, errors.New("ожидается вердикт OK или REWORK")
		}
		negative = decision == "REWORK"
	} else {
		var fields map[string]json.RawMessage
		if err := json.Unmarshal([]byte(decision), &fields); err != nil || fields == nil {
			return false, errors.New("решение проверяющего должно быть JSON-объектом с булевым result")
		}
		value := strings.TrimSpace(string(fields["result"]))
		if value != "true" && value != "false" {
			return false, errors.New("решение проверяющего должно содержать result: true или false")
		}
		negative = value == "false"
	}
	if negative && strings.TrimSpace(outputs[p.feedback]) == "" {
		return false, errors.New("отрицательное решение требует непустых замечаний")
	}

	return negative, nil
}

type checkFailure struct {
	result model.CheckResult
	err    error
}

func (e *checkFailure) Error() string { return e.err.Error() }
func (e *checkFailure) Unwrap() error { return e.err }
