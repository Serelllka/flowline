package git

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"flowline/internal/model"
)

// VerifyCommit checks an exact saved object, never a mutable branch name.
func VerifyCommit(ctx context.Context, repository model.Repository, sha string) error {
	_, err := verifiedCommit(ctx, repository, sha)

	return err
}

// RetainCheckpoint keeps detached execution commits reachable without touching
// the user's checkout. A checkpoint ref can be created once, never redirected.
func RetainCheckpoint(ctx context.Context, repository model.Repository, runID, attemptID, kind, sha string) error {
	if !model.ValidID(runID) || !model.ValidID(attemptID) || (kind != "input" && kind != "result") {
		return errors.New("invalid checkpoint reference")
	}

	commit, err := verifiedCommit(ctx, repository, sha)
	if err != nil {
		return err
	}

	ref := "refs/flowline/" + runID + "/" + attemptID + "/" + kind
	if _, err = gitCommand(ctx, repository.Path, "update-ref", ref, commit, strings.Repeat("0", len(commit))); err == nil {
		return nil
	}

	current, readErr := gitCommand(ctx, repository.Path, "rev-parse", "--verify", ref)
	if readErr == nil && current == commit {
		return nil
	}

	return fmt.Errorf("cannot retain immutable checkpoint %s: %w", ref, err)
}
