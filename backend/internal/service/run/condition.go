package run

import (
	"encoding/json"
	"fmt"

	"flowline/internal/model"
	"flowline/internal/service/graph"
)

type conditionLoop struct {
	graph.RepeatLoop
	base     string
	feedback string
}

func (e *Engine) advanceConditionLoopsLocked(active *activeRun) {
	for _, loop := range active.conditionLoops {
		check := active.run.Nodes[loop.Edge.From]
		if check.Status == "success" && check.Branch != loop.Edge.Branch {
			controlDecision(active, check.NodeID, "approved", "Условие завершило цикл")
		}
		if check.Status != "success" || check.Branch != loop.Edge.Branch {
			continue
		}

		terminal := true
		for id := range loop.Body {
			state := active.run.Nodes[id]
			status := state.Status
			if status == "error" || (status == "skipped" && state.SkipReason != "branch") || status == "cancelled" || status == "interrupted" {
				controlFailure(active, check.NodeID, fmt.Sprintf("Цикл остановлен: блок %q завершился с ошибкой", id))
				terminal = false
				break
			}
			if status == "waiting" || status == "running" {
				terminal = false
			}
		}
		if !terminal {
			continue
		}

		if check.Iteration >= loop.MaxIterations {
			controlFailure(active, check.NodeID, fmt.Sprintf("Лимит попыток (%d) исчерпан: условие всё ещё выбирает повтор %s", loop.MaxIterations, loop.Edge.Branch))
			continue
		}

		previousInputs := make(map[string]string, len(check.Inputs))
		for key, value := range check.Inputs {
			if key != "loop_feedback" {
				previousInputs[key] = value
			}
		}
		feedback, err := json.Marshal(previousInputs)
		if err != nil {
			controlFailure(active, check.NodeID, "Не удалось сохранить входы предыдущей попытки")
			continue
		}
		controlDecision(active, check.NodeID, "repeat", "Условие выбрало повтор")
		loop.base, loop.feedback = check.Commit, string(feedback)
		iteration := check.Iteration + 1
		if iteration > active.run.Iteration {
			active.run.Iteration = iteration
		}
		active.run.LoopFeedback = loop.feedback
		for id := range loop.Body {
			active.run.Attempts[id] = append(active.run.Attempts[id], active.run.Nodes[id])
			active.run.Nodes[id] = &model.NodeRun{
				AttemptID: model.NewID(), NodeID: id, Iteration: iteration, Status: "waiting",
				Inputs: map[string]string{}, Outputs: map[string]string{},
			}
		}
	}
}

// dependencyState separates an inactive route from a failed dependency. Explicit
// condition edges gate a block; ordinary edges then join all active parents.
func dependencyState(p model.Pipeline, nodeID string, runs map[string]*model.NodeRun, pendingRepeats map[string]bool) string {
	hasGate, selected, gatePending, failed := false, false, false, false
	for _, edge := range p.Edges {
		if edge.To != nodeID || edge.Loop || edge.Branch == "" {
			continue
		}
		hasGate = true
		if pendingRepeats[edge.From] {
			gatePending = true
			continue
		}
		previous := runs[edge.From]
		switch previous.Status {
		case "waiting", "running":
			gatePending = true
		case "success":
			selected = selected || previous.Branch == edge.Branch
		case "skipped":
			failed = failed || previous.SkipReason != "branch"
		default:
			failed = true
		}
	}
	if gatePending {
		return "waiting"
	}
	if hasGate && !selected {
		if failed {
			return "failed"
		}
		return "branch"
	}

	hasIncoming, active, pending := false, false, false
	for _, edge := range p.Edges {
		if edge.To != nodeID || edge.Loop {
			continue
		}
		hasIncoming = true
		if pendingRepeats[edge.From] {
			pending = true
			continue
		}
		previous := runs[edge.From]
		switch previous.Status {
		case "waiting", "running":
			pending = true
		case "success":
			active = active || graph.ActiveEdge(edge, runs)
		case "skipped":
			failed = failed || previous.SkipReason != "branch"
		default:
			failed = true
		}
	}
	if failed {
		return "failed"
	}
	if pending {
		return "waiting"
	}
	if hasIncoming && !active {
		return "branch"
	}

	return "ready"
}
