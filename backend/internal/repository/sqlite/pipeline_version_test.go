package sqlite

import (
	"errors"
	"fmt"
	"path/filepath"
	"testing"

	"flowline/internal/model"
	"flowline/internal/testutil"
)

func TestPipelineVersionAtomicAcrossConnections(t *testing.T) {
	path := filepath.Join(t.TempDir(), "versions.db")
	stores := []*Store{openTestStore(t, path), openTestStore(t, path)}
	draft := testutil.Pipeline()
	version := ""

	for _, step := range []string{"create", "update"} {
		t.Run(step, func(t *testing.T) {
			results := make(chan error, len(stores))
			start := make(chan struct{})
			for i, store := range stores {
				go func(p model.Pipeline) {
					p.Name = fmt.Sprintf("%s-%d", step, i)
					<-start
					_, err := store.SavePipelineVersion(p, &version)
					results <- err
				}(draft)
			}
			close(start)

			var writes, conflicts int
			for range stores {
				err := <-results
				switch {
				case err == nil:
					writes++
				case errors.Is(err, ErrPipelinePrecondition):
					conflicts++
				default:
					t.Errorf("save: %v", err)
				}
			}

			current, err := stores[0].Pipeline(draft.ID)
			if err != nil || current.UpdatedAt == version || writes != 1 || conflicts != 1 {
				t.Fatalf("writes=%d conflicts=%d version=%s err=%v", writes, conflicts, current.UpdatedAt, err)
			}
			version = current.UpdatedAt
		})
	}
}

func TestPipelineVersionAlwaysAdvances(t *testing.T) {
	store := openTestStore(t, ":memory:")
	draft := testutil.Pipeline()
	draft.UpdatedAt = "2099-01-01T00:00:00Z"
	if err := store.SavePipeline(draft); err != nil {
		t.Fatal(err)
	}

	saved, err := store.SavePipelineVersion(draft, nil)
	if err != nil || saved.UpdatedAt != "2099-01-01T00:00:00.000000001Z" {
		t.Fatalf("saved=%+v err=%v", saved, err)
	}
}
