package sqlite

import (
	"encoding/json"
	"errors"
	"path/filepath"
	"strings"
	"testing"

	"flowline/internal/model"
	"flowline/migrations"
)

func v2Fixture(t *testing.T) (*Store, model.Run) {
	t.Helper()
	s := openTestStore(t, filepath.Join(t.TempDir(), "state.sqlite"))
	r := testRun()
	if err := s.SaveRepository(r.Context.Repository); err != nil {
		t.Fatal(err)
	}
	r.FormatVersion, r.CheckpointID = 2, "checkpoint-0"
	r.Nodes["dev"].AttemptID = "attempt-dev"
	return s, r
}

func fixtureCheckpoint(r model.Run) model.RunCheckpoint {
	return checkpointForRecovery(r, model.RunCheckpoint{})
}

func TestProjectContextAndArtifactCAS(t *testing.T) {
	s, r := v2Fixture(t)
	first, err := s.CreateArtifact(r.Context.Repository.ID, "Spec", "markdown", "# First")
	if err != nil {
		t.Fatal(err)
	}
	ctx, err := s.SaveProjectContext(r.Context.Repository.ID, 0, "Use spec", []model.ArtifactBinding{{Name: "spec", VersionID: first.ID}})
	if err != nil {
		t.Fatal(err)
	}
	second, err := s.CreateArtifactVersion(first.ArtifactID, first.ID, first.ID, "# Second")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.CreateArtifactVersion(first.ArtifactID, first.ID, first.ID, "# Lost"); !errors.Is(err, ErrConflict) {
		t.Fatalf("stale artifact edit: %v", err)
	}
	if _, err := s.SaveProjectContext(r.Context.Repository.ID, 0, "Lost", nil); !errors.Is(err, ErrConflict) {
		t.Fatalf("stale context edit: %v", err)
	}
	saved, err := s.ProjectContextRevision(r.Context.Repository.ID, ctx.ID)
	if err != nil || saved.Artifacts[0].VersionID != first.ID {
		t.Fatalf("pin changed: %+v %v", saved, err)
	}
	old, err := s.ArtifactVersionByID(first.ID)
	if err != nil || old.Content != "# First" || second.Version != 2 {
		t.Fatalf("version lost: %+v %v", old, err)
	}
	other := model.Repository{ID: "other", Name: "Other", Path: "/tmp/other"}
	if err := s.SaveRepository(other); err != nil {
		t.Fatal(err)
	}
	if _, err := s.SaveProjectContext(other.ID, 0, "", []model.ArtifactBinding{{Name: "spec", VersionID: first.ID}}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("cross project pin: %v", err)
	}
	if _, err := s.CreateArtifact(other.ID, "Secret", "json", `{"api_key":"private-value"}`); !errors.Is(err, ErrInvalid) {
		t.Fatalf("secret persisted: %v", err)
	}
	artifacts, err := s.Artifacts(other.ID)
	if err != nil || len(artifacts) != 0 {
		t.Fatalf("failed writes left data: %+v %v", artifacts, err)
	}
	if err := s.exec("UPDATE artifact_versions SET content='changed' WHERE id=?", first.ID); err == nil {
		t.Fatal("immutable version updated")
	}
}

func TestTransitionAtomicallyPublishesAndFreezesAttempt(t *testing.T) {
	s, r := v2Fixture(t)
	r.Snapshot.Nodes[0].ArtifactOutputs = []model.ArtifactDeclaration{{ID: "doc", Name: "Spec", Kind: "text", OutputID: "changes-id"}}
	targets, err := s.EnsureArtifactTargets(r.Context.Repository.ID, r.Snapshot)
	if err != nil {
		t.Fatal(err)
	}
	r.ArtifactTargets = targets
	again, err := s.EnsureArtifactTargets(r.Context.Repository.ID, r.Snapshot)
	if err != nil || again["dev/doc"] != targets["dev/doc"] {
		t.Fatalf("unstable target %v", err)
	}
	if err := s.CreateRun(r, fixtureCheckpoint(r)); err != nil {
		t.Fatal(err)
	}
	r.Revision = 1
	r.CheckpointID = "checkpoint-1"
	state := r.Nodes["dev"]
	state.Status = "success"
	version := model.ArtifactVersion{ID: "version-published", ArtifactID: targets["dev/doc"], Content: "result", Origin: model.ArtifactOrigin{Kind: "block", RunID: r.ID, NodeID: "dev", AttemptID: state.AttemptID, DeclarationID: "doc"}}
	publications := []model.ArtifactPublication{{Version: version}}
	broken := fixtureCheckpoint(r)
	broken.Nodes["dev"] = model.CheckpointNode{Status: "wrong"}
	if err := s.PersistTransition(r, broken, 0, publications); err == nil {
		t.Fatal("invalid checkpoint accepted")
	}
	versions, err := s.ArtifactVersions(version.ArtifactID)
	if err != nil || len(versions) != 0 {
		t.Fatalf("publication leaked %v %v", versions, err)
	}
	attempt, err := s.Attempt(r.ID, state.AttemptID)
	if err != nil || attempt.Status != "running" {
		t.Fatalf("attempt leaked %+v %v", attempt, err)
	}
	if err := s.PersistTransition(r, fixtureCheckpoint(r), 0, publications); err != nil {
		t.Fatal(err)
	}
	if err := s.PersistTransition(r, fixtureCheckpoint(r), 0, publications); !errors.Is(err, ErrConflict) {
		t.Fatalf("stale transition %v", err)
	}
	r.Revision = 2
	r.CheckpointID = "checkpoint-2"
	state.Status = "error"
	if err := s.PersistTransition(r, fixtureCheckpoint(r), 1, nil); !errors.Is(err, ErrImmutable) {
		t.Fatalf("terminal attempt mutable: %v", err)
	}
	state.Status = "success"
	r.ControlOutcomes = []model.ControlOutcome{{NodeID: "dev", AttemptID: state.AttemptID, Kind: "scheduler_error", Message: "merge failed"}}
	r.Status = "error"
	if err := s.PersistTransition(r, fixtureCheckpoint(r), 1, nil); err != nil {
		t.Fatal(err)
	}
	versions, err = s.ArtifactVersions(version.ArtifactID)
	if err != nil || len(versions) != 1 {
		t.Fatalf("duplicate publication %v %v", versions, err)
	}
	checkpoints, err := s.Checkpoints(r.ID)
	if err != nil || len(checkpoints) != 3 {
		t.Fatalf("checkpoint history %v %v", checkpoints, err)
	}
	attempt, err = s.Attempt(r.ID, state.AttemptID)
	if err != nil || attempt.Status != "success" {
		t.Fatalf("control outcome changed attempt %+v %v", attempt, err)
	}
}

func TestV2RecoveryPreservesPausedAndCompletedAttempts(t *testing.T) {
	for _, status := range []string{"paused", "pausing", "running"} {
		t.Run(status, func(t *testing.T) {
			s, r := v2Fixture(t)
			r.Status = status
			if status == "paused" {
				r.Nodes["dev"].Status = "success"
			}
			if err := s.CreateRun(r, fixtureCheckpoint(r)); err != nil {
				t.Fatal(err)
			}
			if err := s.RecoverRuns(); err != nil {
				t.Fatal(err)
			}
			got, err := s.Run(r.ID)
			if err != nil {
				t.Fatal(err)
			}
			if status == "paused" {
				if got.Status != "paused" || got.Revision != 0 {
					t.Fatalf("paused changed %+v", got)
				}
			} else if got.Status != "interrupted" || got.Revision != 1 || got.Nodes["dev"].Status != "interrupted" {
				t.Fatalf("recovery failed %+v", got)
			}
			if _, err := s.Checkpoint(r.ID, "checkpoint-0"); err != nil {
				t.Fatal(err)
			}
		})
	}
}

func TestContinuationStoresSourceFactsAndIdempotency(t *testing.T) {
	s, r := v2Fixture(t)
	r.Nodes["dev"].Status = "success"
	if err := s.CreateRun(r, fixtureCheckpoint(r)); err != nil {
		t.Fatal(err)
	}
	child := r
	child.ID = "child"
	child.ParentRunID = r.ID
	child.OriginCheckpointID = r.CheckpointID
	child.ContinuationRequestID = "request"
	child.CheckpointID = "child-checkpoint"
	inherited := *r.Nodes["dev"]
	inherited.AttemptID = "child-attempt"
	inherited.InheritedFrom = &model.AttemptReference{RunID: r.ID, NodeID: "dev", AttemptID: r.Nodes["dev"].AttemptID}
	child.Nodes = map[string]*model.NodeRun{"dev": &inherited, "review": r.Nodes["review"]}
	if err := s.CreateRun(child, fixtureCheckpoint(child)); err != nil {
		t.Fatal(err)
	}
	stored, err := s.RunByContinuationRequest(r.ID, "request")
	if err != nil || stored.ID != child.ID {
		t.Fatalf("idempotency lookup: %+v %v", stored, err)
	}
	child.ID = "duplicate"
	child.CheckpointID = "duplicate-checkpoint"
	if err := s.CreateRun(child, fixtureCheckpoint(child)); !errors.Is(err, ErrConflict) {
		t.Fatalf("duplicate continuation: %v", err)
	}
}

func TestLegacyImmutableColumnsPreserveOriginalBytes(t *testing.T) {
	s, r := v2Fixture(t)
	r.FormatVersion = 0
	r.CheckpointID = ""
	if err := s.SaveRun(r); err != nil {
		t.Fatal(err)
	}
	rows, err := s.query("SELECT snapshot,git_context,executor_config FROM runs WHERE id=?", r.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.execScript("DROP TRIGGER runs_immutable_context; DROP TRIGGER runs_immutable_executor_config;"); err != nil {
		t.Fatal(err)
	}
	raw := " \n" + rows[0][0] + "\n "
	if err := s.exec("UPDATE runs SET snapshot=? WHERE id=?", raw, r.ID); err != nil {
		t.Fatal(err)
	}
	r.Nodes["dev"].Logs = "new log"
	if err := s.SaveRun(r); err != nil {
		t.Fatal(err)
	}
	if err := s.RecoverRuns(); err != nil {
		t.Fatal(err)
	}
	after, err := s.query("SELECT snapshot,git_context,executor_config FROM runs WHERE id=?", r.ID)
	if err != nil || after[0][0] != raw || after[0][1] != rows[0][1] || after[0][2] != rows[0][2] {
		t.Fatalf("immutable bytes changed %v", err)
	}
}

func TestMigrationUpgradeAndRollbackFromV4(t *testing.T) {
	for _, fail := range []bool{false, true} {
		t.Run(map[bool]string{false: "upgrade", true: "rollback"}[fail], func(t *testing.T) {
			s := openTestStore(t, filepath.Join(t.TempDir(), "upgrade.sqlite"))
			if err := s.execScript("PRAGMA foreign_keys=OFF;"); err != nil {
				t.Fatal(err)
			}
			tables, err := s.query("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
			if err != nil {
				t.Fatal(err)
			}
			for _, row := range tables {
				if err := s.execScript("DROP TABLE " + row[0] + ";"); err != nil {
					t.Fatal(err)
				}
			}
			if err := s.execScript("PRAGMA foreign_keys=ON; CREATE TABLE schema_migrations(name TEXT PRIMARY KEY,applied_at TEXT NOT NULL);"); err != nil {
				t.Fatal(err)
			}
			for _, name := range []string{"001_initial.sql", "002_immutable_runs.sql", "003_executor_snapshot.sql", "004_block_templates.sql"} {
				content, err := migrations.Files.ReadFile(name)
				if err != nil {
					t.Fatal(err)
				}
				if err := s.execScript(string(content)); err != nil {
					t.Fatal(err)
				}
				if err := s.exec("INSERT INTO schema_migrations VALUES(?,?)", name, "now"); err != nil {
					t.Fatal(err)
				}
			}
			r := testRun()
			// Insert an actual pre-v2 record: the current writer requires new columns.
			payload, err := json.Marshal(r)
			if err != nil {
				t.Fatal(err)
			}
			snapshot, _ := json.Marshal(r.Snapshot)
			context, _ := json.Marshal(r.Context)
			if err := s.exec("INSERT INTO runs(id,pipeline_id,pipeline_name,status,created_at,snapshot,git_context,payload,executor_config) VALUES(?,?,?,?,?,?,?,?,?)", r.ID, r.PipelineID, r.PipelineName, r.Status, r.CreatedAt, string(snapshot), string(context), string(payload), "null"); err != nil {
				t.Fatal(err)
			}
			if fail {
				if err := s.execScript("CREATE TABLE artifact_targets(dummy TEXT);"); err != nil {
					t.Fatal(err)
				}
			}
			err = s.migrate()
			if fail {
				if err == nil {
					t.Fatal("conflicting migration succeeded")
				}
				tables, err := s.query("SELECT name FROM sqlite_master WHERE name='artifacts'")
				if err != nil || len(tables) != 0 {
					t.Fatalf("partial migration remains: %v %v", tables, err)
				}
			} else {
				if err != nil {
					t.Fatal(err)
				}
				if err := s.RecoverRuns(); err != nil {
					t.Fatal(err)
				}
			}
			bytes, err := s.query("SELECT snapshot,git_context,executor_config FROM runs WHERE id=?", r.ID)
			if err != nil || bytes[0][0] != string(snapshot) || bytes[0][1] != string(context) || bytes[0][2] != "null" {
				t.Fatalf("upgrade rewrote history %v", err)
			}
		})
	}
}

// Older v2 writers froze an empty targets map as {}, while the run projection
// omitted it. Recovery must preserve that immutable blob and compare its meaning.
func TestV2RecoveryWithOmittedEmptyArtifactTargets(t *testing.T) {
	s, r := v2Fixture(t)
	r.ArtifactTargets = map[string]string{}
	if err := s.CreateRun(r, fixtureCheckpoint(r)); err != nil {
		t.Fatal(err)
	}
	rows, err := s.query("SELECT execution_snapshot FROM runs WHERE id=?", r.ID)
	if err != nil {
		t.Fatal(err)
	}
	original := strings.Replace(rows[0][0], `"artifactTargets":null`, `"artifactTargets":{}`, 1)
	if err := s.execScript("DROP TRIGGER runs_immutable_execution_snapshot;"); err != nil {
		t.Fatal(err)
	}
	if err := s.exec("UPDATE runs SET execution_snapshot=? WHERE id=?", original, r.ID); err != nil {
		t.Fatal(err)
	}
	if err := s.RecoverRuns(); err != nil {
		t.Fatal(err)
	}
	got, err := s.Run(r.ID)
	if err != nil || got.Status != "interrupted" {
		t.Fatalf("recovery: %+v %v", got, err)
	}
	rows, err = s.query("SELECT execution_snapshot FROM runs WHERE id=?", r.ID)
	if err != nil || rows[0][0] != original {
		t.Fatalf("frozen bytes changed: %v", err)
	}
}
