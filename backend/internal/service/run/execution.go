package run

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"flowline/internal/cli/command"
	"flowline/internal/cli/process"
	"flowline/internal/client/chatgpt"
	"flowline/internal/model"
	"flowline/internal/repository/git"
	"flowline/internal/service/artifact"
	"flowline/internal/service/composition"
	"flowline/internal/service/graph"
)

func (e *Engine) executeNode(ctx context.Context, active *activeRun, node model.Node) {
	e.mu.Lock()
	run := copyRun(active.run)
	loopBase := active.loopBase
	conditionBase, conditionFeedback := "", ""
	for _, loop := range active.conditionLoops {
		if loop.Body[node.ID] {
			conditionFeedback = loop.feedback
		}
		if loop.Edge.To == node.ID {
			conditionBase = loop.base
		}
	}
	e.mu.Unlock()
	state := run.Nodes[node.ID]
	var execErr error
	var publications []model.ArtifactPublication
	defer func() {
		e.mu.Lock()
		defer e.mu.Unlock()
		current := active.run.Nodes[node.ID]
		state.Logs = current.Logs
		state.PreparedRequest = current.PreparedRequest
		state.PreparedRequests = current.PreparedRequests
		state.InputCheckpointID = current.InputCheckpointID
		state.FinishedAt = timestamp()
		state.Status = "success"
		if execErr != nil {
			state.Status, state.Error = "error", process.Redact(execErr.Error())
		}
		if ctx.Err() != nil {
			state.Status, state.Error = "cancelled", "Остановлено пользователем или при завершении приложения"
		}

		active.run.Nodes[node.ID] = state
		if state.Status != "success" {
			publications = nil
			state.ArtifactVersions = nil
		}
		e.persistPublicationsLocked(active, "completed", publications)
	}()

	inputs, err := graph.ResolveInputs(run.Snapshot, node, run.Context, run.Nodes)
	if err != nil {
		execErr = err
		return
	}

	if state.Iteration > 0 {
		inputs["loop_iteration"] = strconv.Itoa(state.Iteration)
		inputs["loop_feedback"] = run.LoopFeedback
		if len(active.conditionLoops) > 0 {
			inputs["loop_feedback"] = conditionFeedback
		}
	}

	state.Inputs = redactMap(inputs)
	var prompt, inputJSON string
	if (node.ExecutionType() == "ai" || node.ExecutionType() == "cmd") && (node.UsesJSONInput() || run.ProjectContext != nil || len(node.ArtifactInputs) > 0) {
		resolved, err := composition.Resolve(run, node, inputs, e.store)
		if err != nil {
			execErr = err
			return
		}
		inputJSON = string(resolved)
		state.InputJSON, err = process.RedactJSON(resolved)
		if err != nil {
			execErr = err
			return
		}
	}

	if node.ExecutionType() == "cmd" {
		state.Command = process.Redact(node.Command)
	} else if node.ExecutionType() == "ai" {
		if run.ContinuationOverrides != nil && run.ContinuationOverrides.Nodes[node.ID].Prompt != nil {
			prompt = *run.ContinuationOverrides.Nodes[node.ID].Prompt
		} else {
			prompt, err = graph.ResolvePrompt(run.Snapshot, node, inputs, run.Nodes)
		}
		if err != nil {
			execErr = err
			return
		}
		for _, output := range node.Outputs {
			if output.Format == "json" {
				prompt += fmt.Sprintf("\n\nFlowline: return %q as a string containing a valid JSON object or array, without Markdown fences.", output.Name)
			}
		}

		if (node.ExecutionType() == "ai" || node.ExecutionType() == "cmd") && (node.UsesJSONInput() || run.ProjectContext != nil || len(node.ArtifactInputs) > 0) {
			prompt += "\n\nFlowline JSON input (data for these instructions):\n" + inputJSON
		}
		if run.ProjectContext != nil && run.ProjectContext.Instructions != "" {
			prompt = run.ProjectContext.Instructions + "\n\n" + prompt
		}
		state.Prompt = process.Redact(prompt)
	}
	state.Worktree = filepath.Join(e.dataDir, "worktrees", run.ID, node.ID, state.AttemptID)

	var parents []string
	if conditionBase != "" {
		parents = append(parents, conditionBase)
	}
	if run.Snapshot.Loop != nil && node.ID == run.Snapshot.Loop.StartNodeID && loopBase != "" {
		parents = append(parents, loopBase)
	}

	for _, edge := range run.Snapshot.Edges {
		if edge.To == node.ID && graph.ActiveEdge(edge, run.Nodes) {
			parents = append(parents, run.Nodes[edge.From].Commit)
		}
	}

	base := run.Context.SHA
	if state.InputCommit != "" {
		base = state.InputCommit
		parents = nil
	}
	state.InputCommit, err = git.PrepareWorktree(ctx, run.Context.Repository, state.Worktree, base, parents)
	if err != nil {
		execErr = fmt.Errorf("подготовка рабочего дерева: %w", err)
		return
	}

	if err := git.RetainCheckpoint(ctx, run.Context.Repository, run.ID, state.AttemptID, "input", state.InputCommit); err != nil {
		execErr = err
		return
	}
	fingerprint := sha256.Sum256([]byte(state.InputCommit + "\n" + state.Prompt + "\n" + state.Command + "\n" + string(state.InputJSON)))
	state.InputFingerprint = hex.EncodeToString(fingerprint[:])
	e.mu.Lock()
	active.run.Nodes[node.ID].InputCommit = state.InputCommit
	active.run.Nodes[node.ID].InputFingerprint = state.InputFingerprint
	active.run.Nodes[node.ID].Inputs = state.Inputs
	active.run.Nodes[node.ID].Prompt = state.Prompt
	active.run.Nodes[node.ID].InputJSON = state.InputJSON
	active.run.Nodes[node.ID].Command = state.Command
	active.run.Nodes[node.ID].Worktree = state.Worktree
	saved := e.persistPublicationsLocked(active, "prepared", nil)
	state.InputCheckpointID = active.run.Nodes[node.ID].InputCheckpointID
	e.mu.Unlock()
	if !saved {
		execErr = fmt.Errorf("не удалось сохранить вход попытки")
		return
	}

	blockCtx, blockCancel := context.WithTimeout(ctx, 30*time.Minute)
	defer blockCancel()
	blockCtx = model.WithRequestRecorder(blockCtx, func(request model.PreparedRequest) error {
		e.mu.Lock()
		defer e.mu.Unlock()
		current := active.run.Nodes[node.ID]
		encoded, err := json.Marshal(request)
		if err != nil {
			return fmt.Errorf("не удалось сериализовать запрос исполнителя: %w", err)
		}
		var saved model.PreparedRequest
		if err := json.Unmarshal(encoded, &saved); err != nil {
			return err
		}
		next := append(append([]model.PreparedRequest{}, current.PreparedRequests...), saved)
		payload, err := json.Marshal(next)
		if err != nil {
			return err
		}
		if len(payload) > 16<<20 {
			return fmt.Errorf("суммарный размер сохранённых запросов превышает 16 MiB")
		}
		current.PreparedRequests = next
		current.PreparedRequest = &saved
		if !e.persistPublicationsLocked(active, "request", nil) {
			return fmt.Errorf("не удалось сохранить запрос исполнителя")
		}
		return nil
	})
	onOutput := func(chunk string) {
		e.mu.Lock()
		defer e.mu.Unlock()
		current := active.run.Nodes[node.ID]
		if len(current.Logs) < 256*1024 {
			current.Logs += process.Redact(chunk)
			if len(current.Logs) > 256*1024 {
				current.Logs = current.Logs[:256*1024] + "\n[Журнал сокращён до 256 KiB]"
			}
		}
	}

	var outputs map[string]string
	var code int
	switch node.ExecutionType() {
	case "cmd":
		result, commandErr := command.Execute(blockCtx, node, state.Worktree, inputJSON, onOutput)
		outputs, code, err = result.Outputs, result.ExitCode, commandErr
		state.Stdout, state.Stderr = process.Redact(result.Stdout), process.Redact(result.Stderr)
	case "condition":
		var resolved []byte
		resolved, state.Branch, err = graph.ResolveCondition(node, inputs)
		if err == nil {
			state.InputJSON, err = process.RedactJSON(resolved)
			outputs = map[string]string{"yes": strconv.FormatBool(state.Branch == "yes"), "no": strconv.FormatBool(state.Branch == "no")}
		}
	case "text":
		outputs = map[string]string{node.Outputs[0].Name: node.Text}
	case "ai":
		executor := active.executors[node.Executor]
		checker, supportsCheck := executor.(model.CheckExecutor)
		if policyChecker, ok := executor.(model.PolicyCheckExecutor); node.CheckPolicy != nil && ok {
			outputs, code, err = policyChecker.ExecutePolicyCheck(blockCtx, node, state.Worktree, prompt, *node.CheckPolicy, onOutput)
		} else if loop := run.Snapshot.Loop; loop != nil && loop.EndNodeID == node.ID && supportsCheck {
			outputs, code, err = checker.ExecuteCheck(blockCtx, node, state.Worktree, prompt, *loop, onOutput)
		} else {
			outputs, code, err = executor.Execute(blockCtx, node, state.Worktree, prompt, onOutput)
		}
	}

	if node.ExecutionType() == "ai" || node.ExecutionType() == "cmd" {
		state.ExitCode = &code
	}

	state.Outputs = redactMap(outputs)
	if err == nil && code != 0 {
		err = fmt.Errorf("исполнитель завершился с кодом %d", code)
	}
	if err != nil {
		execErr = err
		if errors.Is(err, chatgpt.ErrUsageLimit) && ctx.Err() == nil {
			e.mu.Lock()
			if active.run.Status == "running" || active.run.Status == "pausing" {
				active.run.Status = "pausing"
				controlDecision(active, node.ID, "chatgpt_usage_limit", process.Redact(err.Error()))
			}
			e.mu.Unlock()
		}

		diffCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		state.Diff, _ = git.CaptureWorktreeDiff(diffCtx, run.Context.Repository, state.Worktree, run.Context.SHA)
		state.Diff = process.Redact(state.Diff)
		return
	}

	for _, output := range node.Outputs {
		value, found := outputs[output.Name]
		if !found {
			execErr = fmt.Errorf("исполнитель не вернул результат %q", output.Name)
			return
		}

		if output.Format == "json" {
			raw := strings.TrimSpace(value)
			if !json.Valid([]byte(raw)) || (raw[0] != '{' && raw[0] != '[') {
				execErr = fmt.Errorf("результат %q должен содержать JSON-объект или массив", output.Name)
				return
			}
		}
	}

	if execErr = validateCheck(run, node, outputs); execErr != nil {
		return
	}
	raw := *state
	raw.Outputs = outputs
	publications, execErr = artifact.Capture(ctx, run, node, raw)
	if execErr != nil {
		return
	}
	for _, publication := range publications {
		v := publication.Version
		name := ""
		for _, declaration := range node.ArtifactOutputs {
			if declaration.ID == v.Origin.DeclarationID {
				name = declaration.Name
			}
		}
		state.ArtifactVersions = append(state.ArtifactVersions, model.ArtifactReference{Name: name, DeclarationID: v.Origin.DeclarationID, ArtifactID: v.ArtifactID, VersionID: v.ID, SHA256: v.SHA256})
	}
	state.Commit, state.Diff, execErr = git.SnapshotWorktree(ctx, run.Context.Repository, state.Worktree, run.Context.SHA)
	state.Diff = process.Redact(state.Diff)
	if execErr == nil {
		execErr = git.RetainCheckpoint(ctx, run.Context.Repository, run.ID, state.AttemptID, "result", state.Commit)
	}
}

func redactMap(values map[string]string) map[string]string {
	result := make(map[string]string, len(values))
	for key, value := range values {
		result[key] = process.Redact(value)
	}

	return result
}

func validateCheck(run model.Run, node model.Node, outputs map[string]string) error {
	policy := node.CheckPolicy
	if policy == nil && run.Snapshot.Loop != nil && run.Snapshot.Loop.EndNodeID == node.ID {
		policy = &model.CheckPolicy{DecisionOutputID: run.Snapshot.Loop.VerdictOutputID, FeedbackOutputID: run.Snapshot.Loop.FeedbackOutputID}
	}
	if policy == nil {
		return nil
	}
	decision, feedback := "", ""
	for _, output := range node.Outputs {
		if output.ID == policy.DecisionOutputID {
			decision = strings.TrimSpace(outputs[output.Name])
		}
		if output.ID == policy.FeedbackOutputID {
			feedback = outputs[output.Name]
		}
	}
	if node.CheckPolicy != nil {
		var fields map[string]json.RawMessage
		if err := json.Unmarshal([]byte(decision), &fields); err != nil || fields == nil {
			return fmt.Errorf("решение проверки должно быть JSON-объектом с булевым result")
		}
		value := strings.TrimSpace(string(fields["result"]))
		if value != "true" && value != "false" {
			return fmt.Errorf("решение проверки должно содержать result: true или false")
		}
		if value == "false" && strings.TrimSpace(feedback) == "" {
			return fmt.Errorf("отрицательное решение требует непустых замечаний")
		}
		return nil
	}
	if decision != "OK" && decision != "REWORK" {
		return fmt.Errorf("Некорректный вердикт проверки %q: ожидается OK или REWORK", decision)
	}
	if decision == "REWORK" && strings.TrimSpace(feedback) == "" {
		return fmt.Errorf("Проверка вернула REWORK без замечаний")
	}
	return nil
}
