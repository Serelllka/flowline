ALTER TABLE runs ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE runs ADD COLUMN execution_snapshot TEXT NOT NULL DEFAULT '';
ALTER TABLE runs ADD COLUMN parent_run_id TEXT REFERENCES runs(id);
ALTER TABLE runs ADD COLUMN origin_checkpoint_id TEXT;
ALTER TABLE runs ADD COLUMN continuation_request_id TEXT;
CREATE UNIQUE INDEX run_continuation_request ON runs(parent_run_id, continuation_request_id)
    WHERE continuation_request_id IS NOT NULL;
CREATE TRIGGER runs_immutable_execution_snapshot BEFORE UPDATE ON runs
WHEN NEW.execution_snapshot != OLD.execution_snapshot
  OR NEW.parent_run_id IS NOT OLD.parent_run_id
  OR NEW.origin_checkpoint_id IS NOT OLD.origin_checkpoint_id
  OR NEW.continuation_request_id IS NOT OLD.continuation_request_id
BEGIN SELECT RAISE(ABORT, 'run execution snapshot is immutable'); END;
CREATE TABLE run_attempts (
    run_id TEXT NOT NULL REFERENCES runs(id),
    attempt_id TEXT NOT NULL,
    node_id TEXT NOT NULL,
    status TEXT NOT NULL,
    payload TEXT NOT NULL,
    PRIMARY KEY(run_id, attempt_id)
);
CREATE TRIGGER run_attempts_terminal_update BEFORE UPDATE ON run_attempts
WHEN OLD.status IN ('success','error','cancelled','skipped','interrupted')
BEGIN SELECT RAISE(ABORT, 'terminal attempts are immutable'); END;
CREATE TRIGGER run_attempts_terminal_delete BEFORE DELETE ON run_attempts
WHEN OLD.status IN ('success','error','cancelled','skipped','interrupted')
BEGIN SELECT RAISE(ABORT, 'terminal attempts are immutable'); END;
CREATE TABLE run_checkpoints (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL REFERENCES runs(id),
    revision INTEGER NOT NULL,
    payload TEXT NOT NULL,
    UNIQUE(run_id, revision)
);
ALTER TABLE runs ADD COLUMN checkpoint_id TEXT REFERENCES run_checkpoints(id) DEFERRABLE INITIALLY DEFERRED;
CREATE TRIGGER run_checkpoints_immutable_update BEFORE UPDATE ON run_checkpoints
BEGIN SELECT RAISE(ABORT, 'run checkpoints are immutable'); END;
CREATE TRIGGER run_checkpoints_immutable_delete BEFORE DELETE ON run_checkpoints
BEGIN SELECT RAISE(ABORT, 'run checkpoints are immutable'); END;
CREATE TABLE run_artifact_references (
    run_id TEXT NOT NULL REFERENCES runs(id),
    version_id TEXT NOT NULL REFERENCES artifact_versions(id),
    PRIMARY KEY(run_id, version_id)
);
