package sqlite

import (
	"errors"
	"time"

	"flowline/internal/model"
)

var ErrPipelinePrecondition = errors.New("версия пайплайна не совпадает. Загрузите граф заново и проверьте изменения")

// SavePipelineVersion assigns a server version. A nil expectation allows
// an unconditional UI save, an empty expectation requires a new pipeline.
func (s *Store) SavePipelineVersion(p model.Pipeline, expected *string) (*model.Pipeline, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	err := s.transaction(func() error {
		rows, err := s.query("SELECT updated_at FROM pipelines WHERE id = ?", p.ID)
		if err != nil {
			return err
		}

		if expected != nil {
			if *expected == "" && len(rows) > 0 {
				return ErrPipelinePrecondition
			}
			if *expected != "" && (len(rows) == 0 || rows[0][0] != *expected) {
				return ErrPipelinePrecondition
			}
		}

		stamp := time.Now().UTC()
		if len(rows) > 0 {
			if previous, err := time.Parse(time.RFC3339Nano, rows[0][0]); err == nil && !stamp.After(previous) {
				stamp = previous.UTC().Add(time.Nanosecond)
			}
		}
		p.UpdatedAt = stamp.Format(time.RFC3339Nano)

		return s.savePipeline(p)
	})
	if err != nil {
		return nil, err
	}

	return &p, nil
}
