package sqlite

import (
	"database/sql"
	"errors"
	"path/filepath"
	"reflect"
	"testing"

	"flowline/internal/model"
)

func storedTemplate() model.BlockTemplate {
	input := `{"task":"{{changes}}","large":9007199254740993}`

	return model.BlockTemplate{ID: "template-1", Name: "Разработчик", Type: "ai", Executor: "codex", Prompt: "Реализуй {{task}}", InputJSON: &input, Outputs: []model.TemplateOutput{{Name: "changes"}}}
}

func TestTemplatesPersistUpdateAndDeleteWithoutChangingPipelineHistory(t *testing.T) {
	path := filepath.Join(t.TempDir(), "flowline.db")
	store := openTestStore(t, path)
	templates, err := store.Templates()
	if err != nil || templates == nil || len(templates) != 0 {
		t.Fatalf("empty library: %+v %v", templates, err)
	}

	original := storedTemplate()
	saved, err := store.SaveTemplate(original)
	if err != nil || saved.UpdatedAt == "" {
		t.Fatalf("save: %+v %v", saved, err)
	}

	history := testRun()
	history.Snapshot.Nodes[0].Prompt = saved.Prompt
	if err := store.SavePipeline(history.Snapshot); err != nil {
		t.Fatal(err)
	}

	if err := store.SaveRun(history); err != nil {
		t.Fatal(err)
	}

	if err := store.Close(); err != nil {
		t.Fatal(err)
	}

	store = openTestStore(t, path)
	restored, err := store.Template(saved.ID)
	if err != nil || !reflect.DeepEqual(restored, saved) {
		t.Fatalf("reopen lost template: %+v %v", restored, err)
	}

	restored.Name, restored.Prompt = "Новый шаблон", "Другой промпт"
	updated, err := store.SaveTemplate(restored)
	if err != nil || updated.UpdatedAt == saved.UpdatedAt {
		t.Fatalf("update: %+v %v", updated, err)
	}

	templates, err = store.Templates()
	if err != nil || len(templates) != 1 || !reflect.DeepEqual(templates[0], updated) {
		t.Fatalf("upsert did not replace exactly one template: %+v %v", templates, err)
	}

	if err := store.DeleteTemplate(saved.ID); err != nil {
		t.Fatal(err)
	}

	if err := store.DeleteTemplate(saved.ID); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("missing delete: %v", err)
	}

	pipeline, err := store.Pipeline(history.PipelineID)
	if err != nil || !reflect.DeepEqual(pipeline, history.Snapshot) {
		t.Fatalf("template edit/delete changed pipeline: %+v %v", pipeline, err)
	}

	run, err := store.Run(history.ID)
	if err != nil || !reflect.DeepEqual(run, history) {
		t.Fatalf("template edit/delete changed run: %+v %v", run, err)
	}

	if err := store.Close(); err != nil {
		t.Fatal(err)
	}

	store = openTestStore(t, path)
	if _, err := store.Template(saved.ID); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("deleted template returned after reopen: %v", err)
	}
}

func TestTemplateMigrationUpgradesExistingDatabase(t *testing.T) {
	path := filepath.Join(t.TempDir(), "flowline.db")
	store := openTestStore(t, path)
	history := testRun()
	if err := store.SavePipeline(history.Snapshot); err != nil {
		t.Fatal(err)
	}

	if err := store.SaveRun(history); err != nil {
		t.Fatal(err)
	}

	if err := store.execScript("DROP TABLE block_templates; DELETE FROM schema_migrations WHERE name='004_block_templates.sql';"); err != nil {
		t.Fatal(err)
	}

	if err := store.Close(); err != nil {
		t.Fatal(err)
	}

	store = openTestStore(t, path)
	if _, err := store.SaveTemplate(storedTemplate()); err != nil {
		t.Fatalf("upgraded database cannot save templates: %v", err)
	}

	if err := store.migrate(); err != nil {
		t.Fatalf("migration is not idempotent: %v", err)
	}

	run, err := store.Run(history.ID)
	if err != nil || !reflect.DeepEqual(run, history) {
		t.Fatalf("migration changed existing history: %+v %v", run, err)
	}

	pipeline, err := store.Pipeline(history.PipelineID)
	if err != nil || !reflect.DeepEqual(pipeline, history.Snapshot) {
		t.Fatalf("migration changed existing pipeline: %+v %v", pipeline, err)
	}
}

func TestTemplateStoreRejectsInvalidUpdateAndParameterizesIDs(t *testing.T) {
	store := openTestStore(t, ":memory:")
	saved, err := store.SaveTemplate(storedTemplate())
	if err != nil {
		t.Fatal(err)
	}

	invalid := saved
	invalid.Outputs = nil
	if _, err := store.SaveTemplate(invalid); err == nil {
		t.Fatal("invalid template accepted")
	}

	if err := store.DeleteTemplate("' OR 1=1; DROP TABLE block_templates;--"); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("delete interpolated an ID: %v", err)
	}

	restored, err := store.Template(saved.ID)
	if err != nil || !reflect.DeepEqual(restored, saved) {
		t.Fatalf("invalid mutation changed the template: %+v %v", restored, err)
	}
}
