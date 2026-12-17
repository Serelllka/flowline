package command

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"flowline/internal/model"
)

func TestRequestPersistenceFailurePreventsShellExecution(t *testing.T) {
	root := t.TempDir()
	failure := errors.New("cannot persist request")
	ctx := model.WithRequestRecorder(context.Background(), func(model.PreparedRequest) error { return failure })

	result, err := Execute(ctx, model.Node{Command: "touch must-not-exist"}, root, "{}", nil)
	if !errors.Is(err, failure) || result.ExitCode == 0 {
		t.Fatalf("failed request admitted: %#v %v", result, err)
	}
	if _, err := os.Stat(filepath.Join(root, "must-not-exist")); !os.IsNotExist(err) {
		t.Fatal("shell ran without persisted input")
	}
}
