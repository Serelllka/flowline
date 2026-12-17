package run

import "flowline/internal/model"

func checkpoint(active *activeRun, reason string) model.RunCheckpoint {
	r := active.run
	cp := model.RunCheckpoint{ID: r.CheckpointID, RunID: r.ID, Revision: r.Revision, CreatedAt: timestamp(), Reason: reason, RunStatus: r.Status, Nodes: map[string]model.CheckpointNode{}, Iteration: r.Iteration, LoopFeedback: r.LoopFeedback, ControlOutcomes: r.ControlOutcomes, LoopState: model.SchedulerState{LegacyBase: active.loopBase, LegacyApproved: active.loopApproved, ConditionLoops: map[string]model.ConditionLoopState{}}}
	for id, n := range r.Nodes {
		cp.Nodes[id] = model.CheckpointNode{AttemptID: n.AttemptID, Status: n.Status, Iteration: n.Iteration, Branch: n.Branch, SkipReason: n.SkipReason, InputCommit: n.InputCommit, Commit: n.Commit}
	}
	for _, loop := range active.conditionLoops {
		cp.LoopState.ConditionLoops[loop.Edge.From] = model.ConditionLoopState{Base: loop.base, Feedback: loop.feedback}
	}
	return cp
}

func controlFailure(active *activeRun, nodeID, message string) {
	if active.run.Error != "" {
		return
	}
	active.run.Error = message
	active.run.ControlOutcomes = append(active.run.ControlOutcomes, model.ControlOutcome{NodeID: nodeID, AttemptID: active.run.Nodes[nodeID].AttemptID, Kind: "scheduler_error", Message: message, CreatedAt: timestamp()})
}

func controlDecision(active *activeRun, nodeID, kind, message string) {
	attemptID := active.run.Nodes[nodeID].AttemptID
	for _, outcome := range active.run.ControlOutcomes {
		if outcome.AttemptID == attemptID && outcome.Kind == kind {
			return
		}
	}
	active.run.ControlOutcomes = append(active.run.ControlOutcomes, model.ControlOutcome{NodeID: nodeID, AttemptID: attemptID, Kind: kind, Message: message, CreatedAt: timestamp()})
}
