package run

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flowline/internal/cli/process"
	"fmt"
	"os"
	"strings"

	"flowline/internal/model"
	"flowline/internal/repository/git"
	"flowline/internal/repository/sqlite"
	"flowline/internal/service/composition"
	"flowline/internal/service/graph"
)

// continuationPlan reconstructs only the selected saved cut, never current rows.
func (e *Engine) continuationPlan(ctx context.Context, id string, req model.ContinuationRequest) (model.Run, model.RunCheckpoint, model.ContinuationPreview, error) {
	preview := model.ContinuationPreview{ParentRunID: id, CheckpointID: req.CheckpointID, StartNodeID: req.StartNodeID, ReusedNodeIDs: []string{}, RerunNodeIDs: []string{}, Errors: []string{}}
	parent, err := e.store.Run(id)
	if err != nil {
		return model.Run{}, model.RunCheckpoint{}, preview, err
	}
	cp, err := e.store.Checkpoint(id, req.CheckpointID)
	if err != nil {
		return model.Run{}, cp, preview, fmt.Errorf("сохранённая точка недоступна: %w", err)
	}
	if _, ok := cp.Nodes[req.StartNodeID]; !ok {
		return model.Run{}, cp, preview, fmt.Errorf("неизвестный начальный блок")
	}
	rerun := map[string]bool{req.StartNodeID: true}
	for nodeID, cut := range cp.Nodes {
		if cut.Status != "success" {
			rerun[nodeID] = true
		}
	}
	for changed := true; changed; {
		changed = false
		for _, edge := range parent.Snapshot.Edges {
			if !edge.Loop && rerun[edge.From] && !rerun[edge.To] {
				rerun[edge.To] = true
				changed = true
			}
		}
	}
	child := copyRun(parent)
	child.ContinuationOverrides = mergeOverrides(child.ContinuationOverrides, req.Overrides)
	child.Nodes = map[string]*model.NodeRun{}
	child.Attempts = map[string][]*model.NodeRun{}
	child.Iteration, child.LoopFeedback = cp.Iteration, cp.LoopFeedback
	child.ControlOutcomes = nil
	for _, node := range child.Snapshot.Nodes {
		cut, ok := cp.Nodes[node.ID]
		if !ok {
			return model.Run{}, cp, preview, fmt.Errorf("точка не содержит блок %s", node.ID)
		}
		if cut.Status != "success" && !(cut.Status == "skipped" && cut.SkipReason == "branch") {
			rerun[node.ID] = true
		}
		if !rerun[node.ID] {
			saved, err := e.store.Attempt(id, cut.AttemptID)
			if err != nil {
				return model.Run{}, cp, preview, err
			}
			if saved.Status != cut.Status || saved.Commit != cut.Commit {
				return model.Run{}, cp, preview, fmt.Errorf("попытка не соответствует сохранённой точке")
			}
			saved.InheritedFrom = &model.AttemptReference{RunID: id, NodeID: node.ID, AttemptID: saved.AttemptID}
			child.Nodes[node.ID] = &saved
			preview.ReusedNodeIDs = append(preview.ReusedNodeIDs, node.ID)
		} else {
			state := &model.NodeRun{NodeID: node.ID, Status: "waiting", Iteration: cut.Iteration, Inputs: map[string]string{}, Outputs: map[string]string{}}
			if node.ID == req.StartNodeID {
				state.InputCommit = cut.InputCommit
			}
			child.Nodes[node.ID] = state
			preview.RerunNodeIDs = append(preview.RerunNodeIDs, node.ID)
		}
	}
	for nodeID := range req.Overrides.Nodes {
		if !rerun[nodeID] || child.Nodes[nodeID] == nil {
			preview.Errors = append(preview.Errors, "Изменение блока "+nodeID+" требует продолжения с этого блока или раньше")
		}
	}
	if req.Overrides.ProjectContextRevisionID != "" {
		for _, nodeID := range preview.ReusedNodeIDs {
			preview.Errors = append(preview.Errors, "Изменение общего контекста требует пересчитать блок "+nodeID)
		}
		revision, err := e.store.ProjectContextRevision(parent.Context.Repository.ID, req.Overrides.ProjectContextRevisionID)
		if err != nil {
			return model.Run{}, cp, preview, err
		}
		child.ProjectContext = &revision
	}
	for i := range child.Snapshot.Nodes {
		node := &child.Snapshot.Nodes[i]
		override := req.Overrides.Nodes[node.ID]
		if override.Prompt != nil && (node.ExecutionType() != "ai" || strings.TrimSpace(*override.Prompt) == "") {
			preview.Errors = append(preview.Errors, "Переопределение промпта доступно только AI-блоку и не может быть пустым")
		}
		if override.InputJSON != nil {
			node.InputJSON = override.InputJSON
		}
		if override.ArtifactInputs != nil {
			node.ArtifactInputs = *override.ArtifactInputs
		}
	}
	if issues := graph.ValidateGraph(child.Snapshot); len(issues) > 0 {
		preview.Errors = append(preview.Errors, issues...)
	}
	if err := composition.ValidatePinnedInputs(child, e.store); err != nil {
		preview.Errors = append(preview.Errors, err.Error())
	}
	for _, state := range child.Nodes {
		for _, sha := range []string{state.InputCommit, state.Commit} {
			if sha != "" {
				if err := git.VerifyCommit(ctx, parent.Context.Repository, sha); err != nil {
					preview.Errors = append(preview.Errors, "Git checkpoint недоступен: "+sha)
				}
			}
		}
	}
	if err := git.VerifyCommit(ctx, parent.Context.Repository, parent.Context.SHA); err != nil {
		preview.Errors = append(preview.Errors, "Исходный Git commit недоступен")
	}
	encoded, err := json.Marshal(struct {
		Checkpoint    model.RunCheckpoint
		Overrides     model.ContinuationOverrides
		Start         string
		Reused, Rerun []string
	}{cp, req.Overrides, req.StartNodeID, preview.ReusedNodeIDs, preview.RerunNodeIDs})
	if err != nil {
		return model.Run{}, cp, preview, err
	}
	digest := sha256.Sum256(encoded)
	preview.Hash = hex.EncodeToString(digest[:])
	return child, cp, preview, nil
}

func (e *Engine) PreviewContinuation(ctx context.Context, id string, req model.ContinuationRequest) (model.ContinuationPreview, error) {
	_, _, preview, err := e.continuationPlan(ctx, id, req)
	return preview, err
}

func (e *Engine) Continue(ctx context.Context, id string, req model.ContinuationRequest) (model.Run, error) {
	if !model.ValidID(req.RequestID) || req.PreviewHash == "" {
		return model.Run{}, fmt.Errorf("нужны requestId и подтверждённый previewHash")
	}
	existing, err := e.store.RunByContinuationRequest(id, req.RequestID)
	if err == nil {
		_, _, retry, planErr := e.continuationPlan(ctx, id, req)
		if planErr != nil {
			return model.Run{}, planErr
		}
		if existing.OriginCheckpointID != req.CheckpointID || existing.ContinuationPreviewHash != req.PreviewHash || retry.Hash != req.PreviewHash {
			return model.Run{}, fmt.Errorf("requestId уже использован для другого продолжения: %w", sqlite.ErrConflict)
		}
		return existing, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return model.Run{}, err
	}
	child, cp, preview, err := e.continuationPlan(ctx, id, req)
	if err != nil {
		return model.Run{}, err
	}
	if preview.Hash != req.PreviewHash {
		return model.Run{}, fmt.Errorf("предпросмотр продолжения устарел: %w", sqlite.ErrConflict)
	}
	if len(preview.Errors) > 0 {
		return model.Run{}, fmt.Errorf("%s", strings.Join(preview.Errors, "; "))
	}
	for _, config := range child.ExecutorConfigs {
		if config.APIKeyEnv != "" {
			process.RegisterSecret(os.Getenv(config.APIKeyEnv))
		}
	}
	e.mu.Lock()
	registry := e.registries[id]
	e.mu.Unlock()
	if registry == nil {
		executors, err := e.buildExecutors(child.ExecutorConfigs)
		if err != nil {
			return model.Run{}, err
		}
		registry = map[string]model.Executor{}
		for _, executor := range executors {
			registry[executor.Info().ID] = executor
		}
	}
	for _, node := range child.Snapshot.Nodes {
		if child.Nodes[node.ID].Status == "waiting" && node.ExecutionType() == "ai" {
			if err := validateExecutor(node, registry[node.Executor]); err != nil {
				return model.Run{}, err
			}
		}
	}
	child.ID, child.CheckpointID = model.NewID(), model.NewID()
	child.ParentRunID, child.OriginCheckpointID, child.ContinuationRequestID = id, cp.ID, req.RequestID
	child.ContinuationPreviewHash = preview.Hash
	child.FormatVersion, child.Revision = 2, 0
	child.Status, child.CreatedAt, child.FinishedAt, child.Error, child.Diff = "running", timestamp(), "", "", ""
	for _, state := range child.Nodes {
		state.AttemptID = model.NewID()
		if state.InheritedFrom == nil {
			state.InputCheckpointID = ""
		}
	}
	loopBody, err := graph.LoopBody(child.Snapshot)
	if err != nil {
		return model.Run{}, err
	}
	repeats, err := graph.ConditionLoops(child.Snapshot)
	if err != nil {
		return model.Run{}, err
	}
	runCtx, cancel := context.WithCancel(context.Background())
	active := &activeRun{run: child, executors: registry, cancel: cancel, done: make(chan struct{}), wake: make(chan struct{}, 1), loopBody: loopBody, loopBase: cp.LoopState.LegacyBase, loopApproved: cp.LoopState.LegacyApproved}
	for _, repeat := range repeats {
		saved := cp.LoopState.ConditionLoops[repeat.Edge.From]
		active.conditionLoops = append(active.conditionLoops, &conditionLoop{RepeatLoop: repeat, base: saved.Base, feedback: saved.Feedback})
	}
	for _, nodeID := range preview.RerunNodeIDs {
		if loopBody[nodeID] {
			active.loopApproved = false
		}
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.closing {
		cancel()
		return model.Run{}, fmt.Errorf("приложение завершает работу")
	}
	if err := e.store.CreateRun(child, checkpoint(active, "continuation")); err != nil {
		cancel()
		if existing, lookupErr := e.store.RunByContinuationRequest(id, req.RequestID); lookupErr == nil && existing.OriginCheckpointID == req.CheckpointID && existing.ContinuationPreviewHash == req.PreviewHash {
			return existing, nil
		}
		return model.Run{}, err
	}
	active.lastSaved = copyRun(child)
	e.active[child.ID], e.registries[child.ID] = active, registry
	go e.schedule(runCtx, active)
	return copyRun(child), nil
}

func mergeOverrides(parent *model.ContinuationOverrides, delta model.ContinuationOverrides) *model.ContinuationOverrides {
	merged := model.ContinuationOverrides{Nodes: map[string]model.NodeOverride{}}
	if parent != nil {
		merged.ProjectContextRevisionID = parent.ProjectContextRevisionID
		for id, override := range parent.Nodes {
			merged.Nodes[id] = override
		}
	}
	for id, next := range delta.Nodes {
		previous := merged.Nodes[id]
		if next.Prompt != nil {
			previous.Prompt = next.Prompt
		}
		if next.InputJSON != nil {
			previous.InputJSON = next.InputJSON
		}
		if next.ArtifactInputs != nil {
			previous.ArtifactInputs = next.ArtifactInputs
		}
		merged.Nodes[id] = previous
	}
	if delta.ProjectContextRevisionID != "" {
		merged.ProjectContextRevisionID = delta.ProjectContextRevisionID
	}
	return &merged
}
