package sqlite

import (
	"database/sql"
	"encoding/json"
	"time"

	"flowline/internal/model"
)

func (s *Store) SaveTemplate(template model.BlockTemplate) (model.BlockTemplate, error) {
	template, err := model.NormalizeBlockTemplate(template)
	if err != nil {
		return model.BlockTemplate{}, err
	}

	template.UpdatedAt = time.Now().UTC().Format(time.RFC3339Nano)
	payload, err := json.Marshal(template)
	if err != nil {
		return model.BlockTemplate{}, err
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	if err := s.exec(`INSERT INTO block_templates(id, name, updated_at, payload) VALUES (?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET name=excluded.name, updated_at=excluded.updated_at, payload=excluded.payload`,
		template.ID, template.Name, template.UpdatedAt, string(payload)); err != nil {
		return model.BlockTemplate{}, err
	}

	return template, nil
}

func (s *Store) Templates() ([]model.BlockTemplate, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	rows, err := s.query("SELECT payload FROM block_templates ORDER BY updated_at DESC, id")
	if err != nil {
		return nil, err
	}

	return decodeRows[model.BlockTemplate](rows)
}

func (s *Store) Template(id string) (model.BlockTemplate, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	rows, err := s.query("SELECT payload FROM block_templates WHERE id = ?", id)

	return decodeOne[model.BlockTemplate](rows, err)
}

func (s *Store) DeleteTemplate(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	if err := s.exec("DELETE FROM block_templates WHERE id = ?", id); err != nil {
		return err
	}

	rows, err := s.query("SELECT changes()")
	if err != nil {
		return err
	}

	if rows[0][0] == "0" {
		return sql.ErrNoRows
	}

	return nil
}
