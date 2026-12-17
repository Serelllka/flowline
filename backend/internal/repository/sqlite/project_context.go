package sqlite

import (
	"encoding/json"
	"strconv"

	"flowline/internal/model"
)

func (s *Store) ProjectContext(repositoryID string) (model.ProjectContextRevision, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	return s.projectContext(repositoryID)
}

func (s *Store) projectContext(repositoryID string) (model.ProjectContextRevision, error) {
	if err := s.repositoryExists(repositoryID); err != nil {
		return model.ProjectContextRevision{}, err
	}
	rows, err := s.query("SELECT r.payload FROM project_context_revisions r JOIN project_context_heads h ON h.revision_id=r.id WHERE h.repository_id=?", repositoryID)
	if err != nil {
		return model.ProjectContextRevision{}, err
	}
	if len(rows) == 0 {
		return model.ProjectContextRevision{RepositoryID: repositoryID, Artifacts: []model.ArtifactBinding{}}, nil
	}

	return decodeOne[model.ProjectContextRevision](rows, nil)
}

func (s *Store) ProjectContextRevision(repositoryID, revisionID string) (model.ProjectContextRevision, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	return s.projectContextRevision(repositoryID, revisionID)
}

func (s *Store) projectContextRevision(repositoryID, revisionID string) (model.ProjectContextRevision, error) {
	rows, err := s.query("SELECT payload FROM project_context_revisions WHERE repository_id=? AND id=?", repositoryID, revisionID)

	return decodeOne[model.ProjectContextRevision](rows, err)
}

func (s *Store) SaveProjectContext(repositoryID string, expectedRevision int64, instructions string, artifacts []model.ArtifactBinding) (model.ProjectContextRevision, error) {
	if expectedRevision < 0 {
		return model.ProjectContextRevision{}, invalid("некорректная версия контекста")
	}
	if err := safeContent("text", instructions); err != nil {
		return model.ProjectContextRevision{}, err
	}
	if err := model.ValidateArtifactBindings(artifacts, true); err != nil {
		return model.ProjectContextRevision{}, invalid(err.Error())
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	var revision model.ProjectContextRevision
	err := s.transaction(func() error {
		current, err := s.projectContext(repositoryID)
		if err != nil {
			return err
		}
		if current.Revision != expectedRevision {
			return ErrConflict
		}
		for _, binding := range artifacts {
			if err := s.validateVersionRepository(repositoryID, binding.VersionID); err != nil {
				return err
			}
		}
		revision = model.ProjectContextRevision{ID: model.NewID(), RepositoryID: repositoryID, Revision: expectedRevision + 1, Instructions: instructions, Artifacts: append([]model.ArtifactBinding{}, artifacts...), CreatedAt: now()}
		payload, err := json.Marshal(revision)
		if err != nil {
			return err
		}
		if err := s.exec("INSERT INTO project_context_revisions(id,repository_id,revision,payload) VALUES(?,?,?,?)", revision.ID, repositoryID, strconv.FormatInt(revision.Revision, 10), string(payload)); err != nil {
			return err
		}
		for _, binding := range artifacts {
			if err := s.exec("INSERT INTO project_context_artifacts(revision_id,alias,version_id) VALUES(?,?,?)", revision.ID, binding.Name, binding.VersionID); err != nil {
				return err
			}
		}

		return s.exec("INSERT INTO project_context_heads(repository_id,revision_id) VALUES(?,?) ON CONFLICT(repository_id) DO UPDATE SET revision_id=excluded.revision_id", repositoryID, revision.ID)
	})

	return revision, err
}
