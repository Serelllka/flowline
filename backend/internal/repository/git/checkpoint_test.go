package git

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"flowline/internal/testutil"
)

func TestCheckpointRefRetainsExactCommitWithoutChangingSource(t *testing.T) {
	repo, base := testutil.Repository(t)
	ctx := context.Background()
	work := filepath.Join(t.TempDir(), "attempt")
	if _, err := PrepareWorktree(ctx, repo, work, base, nil); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(work, "result.txt"), []byte("result"), 0600); err != nil {
		t.Fatal(err)
	}
	result, _, err := SnapshotWorktree(ctx, repo, work, base)
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ {
		if err := RetainCheckpoint(ctx, repo, "run", "attempt", "input", base); err != nil {
			t.Fatal(err)
		}
	}
	if err := RetainCheckpoint(ctx, repo, "run", "attempt", "input", result); err == nil {
		t.Fatal("immutable ref redirected")
	}
	if err := RetainCheckpoint(ctx, repo, "run", "attempt", "result", result); err != nil {
		t.Fatal(err)
	}
	if _, err := gitCommand(ctx, repo.Path, "worktree", "remove", "--force", work); err != nil {
		t.Fatal(err)
	}
	if _, err := gitCommand(ctx, repo.Path, "gc", "--prune=now"); err != nil {
		t.Fatal(err)
	}
	if err := VerifyCommit(ctx, repo, result); err != nil {
		t.Fatal("checkpoint lost after gc", err)
	}
	head, err := gitCommand(ctx, repo.Path, "rev-parse", "HEAD")
	if err != nil || head != base {
		t.Fatal("source HEAD changed", head, err)
	}
}
