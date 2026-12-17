package artifact

import (
	"context"
	"crypto/sha256"
	"fmt"
	"os"
	"path/filepath"
	"testing"

	"flowline/internal/model"
)

func TestCaptureUsesStableOutputAndPreservesLiteralDocument(t *testing.T) {
	node := model.Node{ID: "node", Outputs: []model.Output{{ID: "output", Name: "renamed"}}, ArtifactOutputs: []model.ArtifactDeclaration{{ID: "document", Name: "Спецификация", Kind: "markdown", OutputID: "output"}}}
	run := model.Run{ID: "run", Context: model.GitContext{Repository: model.Repository{ID: "repo"}}, ArtifactTargets: map[string]string{"node/document": "artifact"}}
	const content = "# Документ\n{{literal}}\n900719925474099312345\n"
	state := model.NodeRun{AttemptID: "attempt", Outputs: map[string]string{"renamed": content}}

	publications, err := Capture(context.Background(), run, node, state)
	if err != nil || len(publications) != 1 {
		t.Fatalf("capture: %v %#v", err, publications)
	}
	v := publications[0].Version
	if v.Content != content || v.ArtifactID != "artifact" || v.Origin.AttemptID != "attempt" || v.Origin.DeclarationID != "document" || v.SHA256 != fmt.Sprintf("%x", sha256.Sum256([]byte(content))) {
		t.Fatalf("wrong artifact/provenance: %#v", v)
	}
}

func TestCaptureRejectsUnsafePathsAndSecrets(t *testing.T) {
	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, "document.md"), []byte("document"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("document.md", filepath.Join(root, "alias")); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{"../outside", "alias", ".git/config", ".env", root} {
		node := model.Node{ID: "node", ArtifactOutputs: []model.ArtifactDeclaration{{ID: "doc", Name: "doc", Kind: "text", Path: path}}}
		run := model.Run{ArtifactTargets: map[string]string{"node/doc": "artifact"}}
		if _, err := Capture(context.Background(), run, node, model.NodeRun{AttemptID: "attempt", Worktree: root}); err == nil {
			t.Fatalf("unsafe path accepted: %s", path)
		}
	}
	if err := ValidateContent("json", `{"api_key":"sensitive-example"}`); err == nil {
		t.Fatal("credential document accepted")
	}
	if err := ValidateContent("json", `{"number":900719925474099312345}`); err != nil {
		t.Fatal(err)
	}
}
