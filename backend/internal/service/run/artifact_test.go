package run

import (
	"context"
	"strings"
	"testing"

	"flowline/internal/model"
)

func TestRunPublishesArtifactsAndPassesPinnedContent(t *testing.T) {
	engine, store, repo, p := engineFixture(t)
	document := model.Node{ID: "document", Name: "Document", Type: "text", Text: "exact documentation", Outputs: []model.Output{{ID: "text-output", Name: "text"}}, ArtifactOutputs: []model.ArtifactDeclaration{{ID: "spec", Name: "Specification", Kind: "markdown", OutputID: "text-output"}}}
	consumer := commandNode("consumer", "cat")
	consumer.ArtifactInputs = []model.ArtifactBinding{{Name: "spec", NodeID: "document", DeclarationID: "spec"}}
	p.Nodes = []model.Node{document, consumer}
	p.Edges = []model.Edge{{From: "document", To: "consumer"}}
	first := waitRun(t, engine, startPipeline(t, engine, store, repo, p).ID)
	if first.Status != "success" {
		t.Fatalf("artifact execution failed %s %+v", first.Error, first.Nodes)
	}
	refs := first.Nodes["document"].ArtifactVersions
	if len(refs) != 1 || refs[0].Name != "Specification" {
		t.Fatalf("missing publication %+v", refs)
	}
	version, err := store.ArtifactVersionByID(refs[0].VersionID)
	if err != nil {
		t.Fatal(err)
	}
	if version.Content != "exact documentation" || version.Origin.AttemptID != first.Nodes["document"].AttemptID {
		t.Fatal("wrong content/provenance", version)
	}
	if !strings.Contains(first.Nodes["consumer"].Outputs["stdout"], refs[0].VersionID) || !strings.Contains(string(first.Nodes["consumer"].InputJSON), "exact documentation") {
		t.Fatal("artifact not passed to actual command")
	}
	p.Nodes[0].Text = "revision two"
	if err := store.SavePipeline(p); err != nil {
		t.Fatal(err)
	}
	started, err := engine.Start(context.Background(), p.ID, repo.ID, "main", 0)
	if err != nil {
		t.Fatal(err)
	}
	second := waitRun(t, engine, started.ID)
	if second.Status != "success" {
		t.Fatal(second.Error)
	}
	next := second.Nodes["document"].ArtifactVersions[0]
	if next.ArtifactID != refs[0].ArtifactID || next.VersionID == refs[0].VersionID {
		t.Fatal("logical artifact target changed")
	}
	original, _ := store.ArtifactVersionByID(refs[0].VersionID)
	if original.Content != "exact documentation" {
		t.Fatal("earlier version overwritten")
	}
}

func TestConditionLoopWithPinnedProjectContext(t *testing.T) {
	engine, store, repo, p := engineFixture(t)
	version, err := store.CreateArtifact(repo.ID, "Project instructions", "markdown", "pinned project document")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.SaveProjectContext(repo.ID, 0, "shared instructions", []model.ArtifactBinding{{Name: "guide", VersionID: version.ID}}); err != nil {
		t.Fatal(err)
	}
	conditionLoopPipeline(&p)
	result := waitRun(t, engine, startPipeline(t, engine, store, repo, p).ID)
	if result.Status != "success" || result.Iteration != 2 {
		t.Fatalf("condition with context failed: %s %s %+v", result.Status, result.Error, result.Nodes["choice"])
	}
	if !strings.Contains(string(result.Nodes["dev"].InputJSON), "pinned project document") {
		t.Fatal("CMD did not receive pinned common context")
	}
	if len(result.Nodes["task"].InputJSON) != 0 {
		t.Fatal("text leaf consumed project JSON context")
	}
}
