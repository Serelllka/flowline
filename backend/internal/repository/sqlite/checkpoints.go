package sqlite

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"strconv"

	"flowline/internal/model"
)

func validateRun(run model.Run) error {
	if !model.ValidID(run.ID) || !model.ValidID(run.PipelineID) || run.PipelineID != run.Snapshot.ID || run.CreatedAt == "" {
		return invalid("invalid run identity")
	}
	if err := model.ValidateDraft(run.Snapshot); err != nil {
		return invalid("invalid run snapshot: " + err.Error())
	}
	switch run.Status {
	case "waiting", "running", "pausing", "paused", "success", "error", "cancelled", "interrupted":
	default:
		return invalid("invalid run status")
	}

	return nil
}

func executionSnapshot(run model.Run) ([]byte, error) {
	// Run omits an empty target map. Normalize both forms so decoding a saved
	// projection cannot turn an unchanged configuration into a mutation.
	if len(run.ArtifactTargets) == 0 {
		run.ArtifactTargets = nil
	}

	return json.Marshal(struct {
		ContinuationPreviewHash string                        `json:"continuationPreviewHash"`
		FormatVersion           int                           `json:"formatVersion"`
		ProjectContext          *model.ProjectContextRevision `json:"projectContext"`
		ArtifactTargets         map[string]string             `json:"artifactTargets"`
		ParentRunID             string                        `json:"parentRunId"`
		OriginCheckpointID      string                        `json:"originCheckpointId"`
		ContinuationRequestID   string                        `json:"continuationRequestId"`
		ContinuationOverrides   *model.ContinuationOverrides  `json:"continuationOverrides"`
	}{run.ContinuationPreviewHash, run.FormatVersion, run.ProjectContext, run.ArtifactTargets, run.ParentRunID, run.OriginCheckpointID, run.ContinuationRequestID, run.ContinuationOverrides})
}

func sameJSON(a, b any) bool {
	left, err := json.Marshal(a)
	if err != nil {
		return false
	}
	right, err := json.Marshal(b)

	return err == nil && bytes.Equal(left, right)
}

func sameRunConfiguration(old, next model.Run) bool {
	return old.ID == next.ID && old.PipelineID == next.PipelineID && old.PipelineName == next.PipelineName && old.CreatedAt == next.CreatedAt && sameJSON(old.Snapshot, next.Snapshot) && sameJSON(old.Context, next.Context) && sameJSON(old.ExecutorConfigs, next.ExecutorConfigs)
}

// runPayload preserves the original immutable JSON bytes even if the current
// model has gained optional fields or the old payload contains unknown fields.
func runPayload(run model.Run, snapshot, gitContext, executors string) (string, error) {
	payload, err := json.Marshal(run)
	if err != nil {
		return "", err
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(payload, &fields); err != nil {
		return "", err
	}
	fields["snapshot"] = json.RawMessage(snapshot)
	fields["context"] = json.RawMessage(gitContext)
	fields["executorConfigs"] = json.RawMessage(executors)
	payload, err = json.Marshal(fields)

	return string(payload), err
}

func (s *Store) insertRun(run model.Run, execution string) error {
	snapshot, err := json.Marshal(run.Snapshot)
	if err != nil {
		return err
	}
	gitContext, err := json.Marshal(run.Context)
	if err != nil {
		return err
	}
	executors, err := json.Marshal(run.ExecutorConfigs)
	if err != nil {
		return err
	}
	payload, err := json.Marshal(run)
	if err != nil {
		return err
	}

	return s.exec(`INSERT INTO runs(id,pipeline_id,pipeline_name,created_at,status,snapshot,git_context,payload,executor_config,revision,execution_snapshot,parent_run_id,origin_checkpoint_id,continuation_request_id,checkpoint_id)
		VALUES(?,?,?,?,?,?,?,?,?,?,?,NULLIF(?,''),NULLIF(?,''),NULLIF(?,''),NULLIF(?,''))`,
		run.ID, run.PipelineID, run.PipelineName, run.CreatedAt, run.Status, string(snapshot), string(gitContext), string(payload), string(executors), strconv.FormatInt(run.Revision, 10), execution, run.ParentRunID, run.OriginCheckpointID, run.ContinuationRequestID, run.CheckpointID)
}

func (s *Store) CreateRun(run model.Run, checkpoint model.RunCheckpoint) error {
	if err := validateRun(run); err != nil {
		return err
	}
	if run.FormatVersion != 2 || run.Revision != 0 {
		return invalid("new v2 run must start at revision 0")
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	return s.transaction(func() error {
		rows, err := s.query("SELECT id FROM runs WHERE id=?", run.ID)
		if err != nil {
			return err
		}
		if len(rows) != 0 {
			return ErrConflict
		}
		if run.ParentRunID != "" {
			if !model.ValidID(run.ContinuationRequestID) {
				return invalid("continuation requires an idempotency key")
			}
			if _, err := s.checkpoint(run.ParentRunID, run.OriginCheckpointID); err != nil {
				return err
			}
			rows, err := s.query("SELECT id FROM runs WHERE parent_run_id=? AND continuation_request_id=?", run.ParentRunID, run.ContinuationRequestID)
			if err != nil {
				return err
			}
			if len(rows) != 0 {
				return ErrConflict
			}
			parent, err := s.run(run.ParentRunID)
			if err != nil {
				return err
			}
			if parent.Context.Repository.ID != run.Context.Repository.ID {
				return invalid("continuation belongs to a different project")
			}
		} else if run.OriginCheckpointID != "" || run.ContinuationRequestID != "" || run.ContinuationOverrides != nil {
			return invalid("continuation metadata requires parentRunId")
		}
		if err := s.validateRunResources(run); err != nil {
			return err
		}
		frozen, err := executionSnapshot(run)
		if err != nil {
			return err
		}
		if err := s.insertRun(run, string(frozen)); err != nil {
			return err
		}
		if err := s.persistAttempts(run); err != nil {
			return err
		}
		if err := s.persistRunReferences(run); err != nil {
			return err
		}

		return s.insertCheckpoint(run, checkpoint)
	})
}

func (s *Store) PersistTransition(run model.Run, checkpoint model.RunCheckpoint, expectedRevision int64, publications []model.ArtifactPublication) error {
	if err := validateRun(run); err != nil {
		return err
	}
	if run.FormatVersion != 2 || expectedRevision < 0 || run.Revision != expectedRevision+1 {
		return invalid("invalid transition revision")
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	return s.transaction(func() error {
		return s.persistTransition(run, checkpoint, expectedRevision, publications)
	})
}

func (s *Store) persistTransition(run model.Run, checkpoint model.RunCheckpoint, expectedRevision int64, publications []model.ArtifactPublication) error {
	rows, err := s.query("SELECT payload,snapshot,git_context,executor_config,execution_snapshot,revision FROM runs WHERE id=?", run.ID)
	old, err := decodeOne[model.Run](rows, err)
	if err != nil {
		return err
	}
	if old.Revision != expectedRevision || rows[0][5] != strconv.FormatInt(expectedRevision, 10) {
		return ErrConflict
	}
	if model.TerminalNodeStatus(old.Status) || !sameRunConfiguration(old, run) {
		return ErrImmutable
	}
	frozen, err := executionSnapshot(run)
	if err != nil {
		return err
	}
	var savedConfiguration model.Run
	if err := json.Unmarshal([]byte(rows[0][4]), &savedConfiguration); err != nil {
		return err
	}
	savedFrozen, err := executionSnapshot(savedConfiguration)
	if err != nil {
		return err
	}
	if old.FormatVersion != 2 || !bytes.Equal(frozen, savedFrozen) {
		return ErrImmutable
	}
	if err := s.persistAttempts(run); err != nil {
		return err
	}
	for _, publication := range publications {
		version := publication.Version
		origin := version.Origin
		state := run.Nodes[origin.NodeID]
		if origin.Kind != "block" || origin.RunID != run.ID || state == nil || state.Status != "success" || state.AttemptID != origin.AttemptID || run.ArtifactTargets[origin.NodeID+"/"+origin.DeclarationID] != version.ArtifactID {
			return invalid("artifact publication does not belong to the completed attempt")
		}
		artifact, err := s.artifact(version.ArtifactID)
		if err != nil {
			return err
		}
		if artifact.RepositoryID != run.Context.Repository.ID {
			return invalid("artifact target belongs to another project")
		}
		if _, err := s.insertArtifactVersion(artifact, version); err != nil {
			return err
		}
	}
	if err := s.persistRunReferences(run); err != nil {
		return err
	}
	if err := s.insertCheckpoint(run, checkpoint); err != nil {
		return err
	}
	payload, err := runPayload(run, rows[0][1], rows[0][2], rows[0][3])
	if err != nil {
		return err
	}

	return s.exec("UPDATE runs SET status=?,payload=?,revision=?,checkpoint_id=? WHERE id=? AND revision=?", run.Status, payload, strconv.FormatInt(run.Revision, 10), run.CheckpointID, run.ID, strconv.FormatInt(expectedRevision, 10))
}

func (s *Store) validateRunResources(run model.Run) error {
	repoID := run.Context.Repository.ID
	if err := s.repositoryExists(repoID); err != nil {
		return err
	}
	if revision := run.ProjectContext; revision != nil {
		if revision.RepositoryID != repoID {
			return invalid("project context belongs to another project")
		}
		if revision.ID == "" {
			if revision.Revision != 0 || revision.Instructions != "" || len(revision.Artifacts) != 0 {
				return invalid("unsaved project context")
			}
		} else {
			stored, err := s.projectContextRevision(repoID, revision.ID)
			if err != nil {
				return err
			}
			if !sameJSON(stored, revision) {
				return ErrImmutable
			}
		}
	}
	declarations := 0
	for _, node := range run.Snapshot.Nodes {
		for _, declaration := range node.ArtifactOutputs {
			declarations++
			target := run.ArtifactTargets[node.ID+"/"+declaration.ID]
			rows, err := s.query("SELECT artifact_id FROM artifact_targets WHERE repository_id=? AND pipeline_id=? AND node_id=? AND declaration_id=?", repoID, run.PipelineID, node.ID, declaration.ID)
			if err != nil {
				return err
			}
			if len(rows) != 1 || rows[0][0] != target {
				return invalid("artifact target was not frozen for this declaration")
			}
		}
	}
	if len(run.ArtifactTargets) != declarations {
		return invalid("unexpected artifact target")
	}

	return nil
}

func (s *Store) persistRunReferences(run model.Run) error {
	versions := map[string]bool{}
	if run.ProjectContext != nil {
		for _, binding := range run.ProjectContext.Artifacts {
			versions[binding.VersionID] = true
		}
	}
	for _, node := range run.Snapshot.Nodes {
		for _, binding := range node.ArtifactInputs {
			if binding.VersionID != "" {
				versions[binding.VersionID] = true
			}
		}
	}
	for _, state := range run.Nodes {
		if state == nil {
			return invalid("nil node state")
		}
		for _, ref := range state.ArtifactVersions {
			version, err := s.artifactVersion(ref.VersionID)
			if err != nil {
				return err
			}
			if version.ArtifactID != ref.ArtifactID || version.SHA256 != ref.SHA256 || ref.DeclarationID != "" && version.Origin.DeclarationID != ref.DeclarationID {
				return invalid("artifact reference does not match saved version")
			}
			versions[ref.VersionID] = true
		}
	}
	for id := range versions {
		if err := s.validateVersionRepository(run.Context.Repository.ID, id); err != nil {
			return err
		}
		if err := s.exec("INSERT OR IGNORE INTO run_artifact_references(run_id,version_id) VALUES(?,?)", run.ID, id); err != nil {
			return err
		}
	}

	return nil
}

func (s *Store) persistAttempts(run model.Run) error {
	attempts := map[string]*model.NodeRun{}
	nodes := make(map[string]bool, len(run.Snapshot.Nodes))
	for _, node := range run.Snapshot.Nodes {
		nodes[node.ID] = true
	}
	if len(run.Nodes) != len(nodes) {
		return invalid("run node projection does not match snapshot")
	}
	add := func(nodeID string, state *model.NodeRun) error {
		if state == nil || state.NodeID != nodeID || !nodes[nodeID] {
			return invalid("invalid attempt node identity")
		}
		if state.Status != "waiting" && state.Status != "running" && !model.TerminalNodeStatus(state.Status) {
			return invalid("invalid attempt status")
		}
		if state.AttemptID == "" {
			if state.Status == "running" || state.Status == "success" {
				return invalid("executed node requires attemptId")
			}
			return nil
		}
		if !model.ValidID(state.AttemptID) {
			return invalid("invalid attempt ID")
		}
		if previous := attempts[state.AttemptID]; previous != nil && !sameJSON(previous, state) {
			return invalid("duplicate attempt identity")
		}
		attempts[state.AttemptID] = state

		return nil
	}
	for nodeID, states := range run.Attempts {
		for _, state := range states {
			if err := add(nodeID, state); err != nil {
				return err
			}
		}
	}
	for nodeID, state := range run.Nodes {
		if err := add(nodeID, state); err != nil {
			return err
		}
	}
	for _, state := range attempts {
		if err := s.validateInherited(run, state); err != nil {
			return err
		}
		payload, err := json.Marshal(state)
		if err != nil {
			return err
		}
		rows, err := s.query("SELECT node_id,status,payload FROM run_attempts WHERE run_id=? AND attempt_id=?", run.ID, state.AttemptID)
		if err != nil {
			return err
		}
		if len(rows) == 0 {
			if err := s.exec("INSERT INTO run_attempts(run_id,attempt_id,node_id,status,payload) VALUES(?,?,?,?,?)", run.ID, state.AttemptID, state.NodeID, state.Status, string(payload)); err != nil {
				return err
			}
			continue
		}
		if rows[0][0] != state.NodeID {
			return ErrImmutable
		}
		if rows[0][2] == string(payload) {
			continue
		}
		if model.TerminalNodeStatus(rows[0][1]) {
			return ErrImmutable
		}
		if err := s.exec("UPDATE run_attempts SET status=?,payload=? WHERE run_id=? AND attempt_id=?", state.Status, string(payload), run.ID, state.AttemptID); err != nil {
			return err
		}
	}

	return nil
}

func (s *Store) validateInherited(run model.Run, state *model.NodeRun) error {
	ref := state.InheritedFrom
	if ref == nil {
		return nil
	}
	sourceRun, err := s.run(ref.RunID)
	if err != nil {
		return err
	}
	if run.ParentRunID == "" || ref.RunID != run.ParentRunID || sourceRun.Context.Repository.ID != run.Context.Repository.ID {
		return invalid("invalid inherited attempt project")
	}
	cut, err := s.checkpoint(run.ParentRunID, run.OriginCheckpointID)
	if err != nil {
		return err
	}
	selected, exists := cut.Nodes[ref.NodeID]
	if !exists || selected.Status != "success" || selected.AttemptID != ref.AttemptID {
		return invalid("inherited attempt is not successful at the selected checkpoint")
	}
	source, err := s.attempt(ref.RunID, ref.AttemptID)
	if err != nil {
		return err
	}
	if source.NodeID != ref.NodeID || source.NodeID != state.NodeID || source.Status != "success" || state.Status != "success" {
		return invalid("only a successful matching attempt can be inherited")
	}
	copy := *state
	copy.AttemptID, copy.InheritedFrom = source.AttemptID, source.InheritedFrom
	if !sameJSON(source, copy) {
		return invalid("inherited execution facts were changed")
	}

	return nil
}

func (s *Store) insertCheckpoint(run model.Run, checkpoint model.RunCheckpoint) error {
	if !model.ValidID(checkpoint.ID) || checkpoint.ID != run.CheckpointID || checkpoint.RunID != run.ID || checkpoint.Revision != run.Revision || checkpoint.CreatedAt == "" || checkpoint.Reason == "" || checkpoint.RunStatus != run.Status || len(checkpoint.Nodes) != len(run.Nodes) {
		return invalid("checkpoint does not match run transition")
	}
	for id, state := range run.Nodes {
		expected := model.CheckpointNode{AttemptID: state.AttemptID, Status: state.Status, Iteration: state.Iteration, Branch: state.Branch, SkipReason: state.SkipReason, InputCommit: state.InputCommit, Commit: state.Commit}
		if actual, found := checkpoint.Nodes[id]; !found || actual != expected {
			return invalid("checkpoint node does not match attempt")
		}
	}
	if checkpoint.Iteration != run.Iteration || checkpoint.LoopFeedback != run.LoopFeedback || !sameJSON(checkpoint.ControlOutcomes, run.ControlOutcomes) {
		return invalid("checkpoint control state does not match run")
	}
	payload, err := json.Marshal(checkpoint)
	if err != nil {
		return err
	}

	return s.exec("INSERT INTO run_checkpoints(id,run_id,revision,payload) VALUES(?,?,?,?)", checkpoint.ID, run.ID, strconv.FormatInt(checkpoint.Revision, 10), string(payload))
}

func (s *Store) Checkpoints(runID string) ([]model.RunCheckpoint, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	if _, err := s.run(runID); err != nil {
		return nil, err
	}
	rows, err := s.query("SELECT payload FROM run_checkpoints WHERE run_id=? ORDER BY revision", runID)
	if err != nil {
		return nil, err
	}

	return decodeRows[model.RunCheckpoint](rows)
}

func (s *Store) Checkpoint(runID, checkpointID string) (model.RunCheckpoint, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	return s.checkpoint(runID, checkpointID)
}

func (s *Store) checkpoint(runID, checkpointID string) (model.RunCheckpoint, error) {
	rows, err := s.query("SELECT payload FROM run_checkpoints WHERE run_id=? AND id=?", runID, checkpointID)

	return decodeOne[model.RunCheckpoint](rows, err)
}

func (s *Store) Attempt(runID, attemptID string) (model.NodeRun, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	return s.attempt(runID, attemptID)
}

func (s *Store) attempt(runID, attemptID string) (model.NodeRun, error) {
	rows, err := s.query("SELECT payload FROM run_attempts WHERE run_id=? AND attempt_id=?", runID, attemptID)

	return decodeOne[model.NodeRun](rows, err)
}

func (s *Store) run(id string) (model.Run, error) {
	rows, err := s.query("SELECT payload FROM runs WHERE id=?", id)

	return decodeOne[model.Run](rows, err)
}

func (s *Store) RunByContinuationRequest(parentRunID, requestID string) (model.Run, error) {
	if requestID == "" {
		return model.Run{}, sql.ErrNoRows
	}
	s.mu.Lock()
	defer s.mu.Unlock()

	rows, err := s.query("SELECT payload FROM runs WHERE parent_run_id=? AND continuation_request_id=?", parentRunID, requestID)

	return decodeOne[model.Run](rows, err)
}

func checkpointForRecovery(run model.Run, previous model.RunCheckpoint) model.RunCheckpoint {
	previous.ID, previous.Revision, previous.CreatedAt = run.CheckpointID, run.Revision, now()
	previous.Reason, previous.RunStatus = "interrupted", run.Status
	previous.RunID, previous.Iteration, previous.LoopFeedback = run.ID, run.Iteration, run.LoopFeedback
	previous.ControlOutcomes = run.ControlOutcomes
	previous.Nodes = make(map[string]model.CheckpointNode, len(run.Nodes))
	for id, state := range run.Nodes {
		previous.Nodes[id] = model.CheckpointNode{AttemptID: state.AttemptID, Status: state.Status, Iteration: state.Iteration, Branch: state.Branch, SkipReason: state.SkipReason, InputCommit: state.InputCommit, Commit: state.Commit}
	}

	return previous
}
