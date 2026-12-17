package run

import (
	"context"
	"strings"

	"flowline/internal/cli/process"
	"flowline/internal/model"
)

func (e *Engine) persistLocked(active *activeRun) bool {
	return e.persistPublicationsLocked(active, "transition", nil)
}

func (e *Engine) persistPublicationsLocked(active *activeRun, reason string, publications []model.ArtifactPublication) bool {
	expected := active.run.Revision
	previousID := active.run.CheckpointID
	active.run.Revision++
	active.run.CheckpointID = model.NewID()
	if reason == "prepared" {
		for _, n := range active.run.Nodes {
			if n.Status == "running" && n.Worktree != "" && n.InputCommit != "" && n.InputCheckpointID == "" {
				n.InputCheckpointID = active.run.CheckpointID
			}
		}
	}
	if err := e.store.PersistTransition(active.run, checkpoint(active, reason), expected, publications); err != nil {
		active.run.Revision, active.run.CheckpointID = expected, previousID
		if active.lastSaved.ID != "" {
			active.run = copyRun(active.lastSaved)
		}
		active.run.Error = "Не удалось сохранить историю: " + process.Redact(err.Error())
		active.cancel()
		active.run.Status = "error"
		return false
	}
	active.lastSaved = copyRun(active.run)
	return true
}

func (e *Engine) schedule(ctx context.Context, active *activeRun) {
	defer close(active.done)
	completed := make(chan string, len(active.run.Snapshot.Nodes))
	inflight := 0

	for {
		e.mu.Lock()
		if ctx.Err() == nil && active.run.Status != "pausing" && active.run.Error == "" {
			e.advanceLoopLocked(active)
			e.advanceConditionLoopsLocked(active)
		}

		pendingRepeats := map[string]bool{}
		if loop := active.run.Snapshot.Loop; loop != nil && !active.loopApproved && active.run.Nodes[loop.EndNodeID].Status == "success" {
			pendingRepeats[loop.EndNodeID] = true
		}
		for _, loop := range active.conditionLoops {
			check := active.run.Nodes[loop.Edge.From]
			if check.Status == "success" && check.Branch == loop.Edge.Branch {
				pendingRepeats[loop.Edge.From] = true
			}
		}

		if active.run.Error != "" {
			pendingRepeats = map[string]bool{}
		}

		// Branch skips below can make a deferred repeat ready without starting
		// another node. Keep the transition pending until the next advance pass.
		pending := ctx.Err() == nil && len(pendingRepeats) > 0
		progressed := false
		for _, node := range active.run.Snapshot.Nodes {
			state := active.run.Nodes[node.ID]
			if state.Status != "waiting" {
				continue
			}

			if ctx.Err() != nil {
				state.Status, state.FinishedAt = "cancelled", timestamp()
				continue
			}

			if active.run.Status == "pausing" {
				pending = true
				continue
			}
			if active.run.Error != "" {
				state.Status, state.Error, state.FinishedAt = "skipped", active.run.Error, timestamp()
				continue
			}
			dependency := dependencyState(active.run.Snapshot, node.ID, active.run.Nodes, pendingRepeats)
			if dependency == "failed" || dependency == "branch" {
				state.Status, state.FinishedAt = "skipped", timestamp()
				if dependency == "branch" {
					state.SkipReason = "branch"
				} else {
					state.Error = "Предшествующий блок не завершился успешно"
				}
				progressed = true
				continue
			}

			pending = true
			if dependency == "ready" && inflight < e.parallel {
				state.Status, state.StartedAt = "running", timestamp()
				if !e.persistLocked(active) {
					state.Status = "cancelled"
					continue
				}
				inflight++
				go func(node model.Node) {
					e.executeNode(ctx, active, node)
					completed <- node.ID
				}(node)
			}
		}
		if inflight == 0 && active.run.Status == "pausing" && ctx.Err() == nil {
			active.run.Status = "paused"
			if e.persistPublicationsLocked(active, "paused", nil) {
				delete(e.active, active.run.ID)
			}
			e.mu.Unlock()
			return
		}
		if inflight == 0 && pending && !progressed {
			active.run.Error = "Граф не может продолжить выполнение: неразрешённые зависимости"
			for _, state := range active.run.Nodes {
				if state.Status == "waiting" {
					state.Status, state.FinishedAt, state.Error = "error", timestamp(), active.run.Error
				}
			}
			pending = false
		}
		e.persistLocked(active)

		if inflight == 0 && !pending {
			active.run.Status = "success"
			for _, node := range active.run.Nodes {
				if node.Status == "error" || (node.Status == "skipped" && node.SkipReason != "branch") {
					active.run.Status = "error"
				}
			}

			if ctx.Err() != nil {
				active.run.Status = "cancelled"
			}
			if active.run.Error != "" {
				active.run.Status = "error"
			}

			active.run.FinishedAt = timestamp()
			var diffs []string
			for _, node := range active.run.Snapshot.Nodes {
				state := active.run.Nodes[node.ID]
				if state.Diff != "" {
					diffs = append(diffs, "--- "+node.Name+" ("+node.ID+") ---\n"+state.Diff)
				}
			}
			active.run.Diff = strings.Join(diffs, "\n")
			if e.persistLocked(active) {
				delete(e.active, active.run.ID)
			}
			e.mu.Unlock()
			return
		}
		e.mu.Unlock()

		if inflight != 0 {
			select {
			case <-completed:
				inflight--
			case <-active.wake:
			}
		}
	}
}
