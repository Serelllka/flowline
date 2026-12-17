package run

import (
	"fmt"
	"strings"

	"flowline/internal/model"
)

// advanceLoopLocked runs before dependency scheduling, so consumers never see a
// successful check until its verdict approves the current attempt.
func (e *Engine) advanceLoopLocked(active *activeRun) {
	loop := active.run.Snapshot.Loop
	if loop == nil || active.loopApproved {
		return
	}

	check := active.run.Nodes[loop.EndNodeID]
	if check.Status != "success" {
		return
	}

	for id := range active.loopBody {
		state := active.run.Nodes[id]
		if state.Status == "waiting" || state.Status == "running" {
			return
		}
		if state.Status == "error" || (state.Status == "skipped" && state.SkipReason != "branch") || state.Status == "cancelled" || state.Status == "interrupted" {
			controlFailure(active, check.NodeID, fmt.Sprintf("Цикл остановлен: блок %q завершился с ошибкой", id))
			return
		}
	}

	var verdict, feedback string
	for _, node := range active.run.Snapshot.Nodes {
		if node.ID != loop.EndNodeID {
			continue
		}
		for _, output := range node.Outputs {
			if output.ID == loop.VerdictOutputID {
				verdict = strings.TrimSpace(check.Outputs[output.Name])
			}
			if output.ID == loop.FeedbackOutputID {
				feedback = check.Outputs[output.Name]
			}
		}
	}

	fail := func(message string) {
		controlFailure(active, check.NodeID, message)
	}

	switch verdict {
	case "OK":
		controlDecision(active, check.NodeID, "approved", "Проверка приняла результат")
		active.loopApproved = true
		return
	case "REWORK":
		if strings.TrimSpace(feedback) == "" {
			fail("Проверка вернула REWORK без замечаний")
			return
		}
	default:
		fail(fmt.Sprintf("Некорректный вердикт проверки %q: ожидается OK или REWORK", verdict))
		return
	}

	active.run.LoopFeedback = feedback
	if active.run.Iteration >= loop.MaxIterations {
		fail(fmt.Sprintf("Лимит попыток (%d) исчерпан: проверка всё ещё требует доработки", loop.MaxIterations))
		return
	}

	controlDecision(active, check.NodeID, "repeat", "Проверка отправила результат на доработку")
	active.loopBase = check.Commit
	active.run.Iteration++
	for id := range active.loopBody {
		active.run.Attempts[id] = append(active.run.Attempts[id], active.run.Nodes[id])
		active.run.Nodes[id] = &model.NodeRun{
			AttemptID: model.NewID(), NodeID: id, Iteration: active.run.Iteration, Status: "waiting",
			Inputs: map[string]string{}, Outputs: map[string]string{},
		}
	}
}
