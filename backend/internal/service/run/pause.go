package run

import (
	"flowline/internal/model"
	"fmt"
)

// Pause closes admission immediately. Already admitted attempts drain normally.
func (e *Engine) Pause(id string) (model.Run, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	active := e.active[id]
	if active == nil {
		saved, err := e.store.Run(id)
		if err != nil {
			return model.Run{}, err
		}
		if saved.Status == "paused" {
			return saved, nil
		}
		return model.Run{}, fmt.Errorf("запуск уже завершён")
	}
	if active.run.Status != "running" && active.run.Status != "pausing" {
		return model.Run{}, fmt.Errorf("запуск нельзя приостановить")
	}
	active.run.Status = "pausing"
	if !e.persistPublicationsLocked(active, "pause_requested", nil) {
		return model.Run{}, fmt.Errorf("%s", active.run.Error)
	}
	select {
	case active.wake <- struct{}{}:
	default:
	}
	return copyRun(active.run), nil
}
