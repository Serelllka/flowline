package sqlite

import (
	"path/filepath"
	"reflect"
	"testing"

	"flowline/internal/model"
)

func TestTextAndPromptBindingsSurviveReopenWithoutChangingHistory(t *testing.T) {
	path := filepath.Join(t.TempDir(), "flowline.db")
	store := openTestStore(t, path)
	text := "  {{literal}}\nRussian: текст\x00end"
	history := testRun()
	history.Snapshot.Nodes[0].Type, history.Snapshot.Nodes[0].Text = "text", text
	history.Snapshot.Nodes[1].PromptSource = &model.Source{NodeID: history.Snapshot.Nodes[0].ID, OutputID: history.Snapshot.Nodes[0].Outputs[0].ID}
	if err := store.SavePipeline(history.Snapshot); err != nil {
		t.Fatal(err)
	}
	if err := store.SaveRun(history); err != nil {
		t.Fatal(err)
	}
	template, err := store.SaveTemplate(model.BlockTemplate{ID: "instructions", Name: "Instructions", Type: "text", Text: text, Outputs: []model.TemplateOutput{{Name: "text"}}})
	if err != nil {
		t.Fatal(err)
	}
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}

	store = openTestStore(t, path)
	pipeline, err := store.Pipeline(history.PipelineID)
	if err != nil || !reflect.DeepEqual(pipeline, history.Snapshot) {
		t.Fatalf("text/binding lost after reopen: %+v %v", pipeline, err)
	}
	restored, err := store.Template(template.ID)
	if err != nil || !reflect.DeepEqual(restored, template) {
		t.Fatalf("text template lost after reopen: %+v %v", restored, err)
	}

	pipeline.Nodes[0].Text = "new instructions"
	pipeline.Nodes[1].PromptSource = nil
	if err := store.SavePipeline(pipeline); err != nil {
		t.Fatal(err)
	}
	persisted, err := store.Run(history.ID)
	if err != nil || !reflect.DeepEqual(persisted, history) {
		t.Fatalf("editing text/binding changed history: %+v %v", persisted, err)
	}
}
