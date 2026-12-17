package sqlite

import (
	"bytes"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"strconv"
	"strings"

	"flowline/internal/cli/process"
	"flowline/internal/model"
)

func safeContent(kind, content string) error {
	if err := model.ValidateArtifactContent(kind, content); err != nil {
		return invalid(err.Error())
	}
	if process.Redact(content) != content {
		return invalid("удалите распознанный секрет перед сохранением")
	}
	if kind == "json" {
		decoder := json.NewDecoder(strings.NewReader(content))
		decoder.UseNumber()
		var value any
		if err := decoder.Decode(&value); err != nil {
			return invalid("некорректный JSON")
		}
		canonical, err := json.Marshal(value)
		if err != nil {
			return err
		}
		redacted, err := process.RedactJSON(canonical)
		if err != nil {
			return err
		}
		if !bytes.Equal(canonical, redacted) {
			return invalid("удалите распознанный секрет перед сохранением")
		}
	}

	return nil
}

func (s *Store) repositoryExists(id string) error {
	rows, err := s.query("SELECT id FROM repositories WHERE id = ?", id)
	if err != nil {
		return err
	}
	if len(rows) == 0 {
		return sql.ErrNoRows
	}

	return nil
}

func (s *Store) Artifacts(repositoryID string) ([]model.Artifact, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	if err := s.repositoryExists(repositoryID); err != nil {
		return nil, err
	}
	rows, err := s.query("SELECT payload FROM artifacts WHERE repository_id = ? AND head_version_id IS NOT NULL ORDER BY id", repositoryID)
	if err != nil {
		return nil, err
	}

	return decodeRows[model.Artifact](rows)
}

func (s *Store) Artifact(id string) (model.Artifact, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	return s.artifact(id)
}

func (s *Store) artifact(id string) (model.Artifact, error) {
	rows, err := s.query("SELECT payload FROM artifacts WHERE id = ?", id)

	return decodeOne[model.Artifact](rows, err)
}

func (s *Store) ArtifactVersions(artifactID string) ([]model.ArtifactVersion, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	if _, err := s.artifact(artifactID); err != nil {
		return nil, err
	}
	rows, err := s.query("SELECT payload FROM artifact_versions WHERE artifact_id = ? ORDER BY ordinal DESC", artifactID)
	if err != nil {
		return nil, err
	}

	return decodeRows[model.ArtifactVersion](rows)
}

func (s *Store) ArtifactVersion(artifactID, versionID string) (model.ArtifactVersion, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	version, err := s.artifactVersion(versionID)
	if err != nil {
		return model.ArtifactVersion{}, err
	}
	if version.ArtifactID != artifactID {
		return model.ArtifactVersion{}, sql.ErrNoRows
	}

	return version, nil
}

func (s *Store) ArtifactVersionByID(versionID string) (model.ArtifactVersion, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	return s.artifactVersion(versionID)
}

func (s *Store) artifactVersion(id string) (model.ArtifactVersion, error) {
	rows, err := s.query("SELECT payload, content FROM artifact_versions WHERE id = ?", id)
	version, err := decodeOne[model.ArtifactVersion](rows, err)
	if err != nil {
		return model.ArtifactVersion{}, err
	}
	version.Content = rows[0][1]
	digest := sha256.Sum256([]byte(version.Content))
	if version.SHA256 != hex.EncodeToString(digest[:]) || version.ByteLength != int64(len(version.Content)) {
		return model.ArtifactVersion{}, invalid("содержимое артефакта не соответствует сохранённой контрольной сумме")
	}

	return version, nil
}

func (s *Store) CreateArtifact(repositoryID, name, kind, content string) (model.ArtifactVersion, error) {
	if strings.TrimSpace(name) == "" || len(name) > 200 {
		return model.ArtifactVersion{}, invalid("укажите название артефакта до 200 байт")
	}
	if err := safeContent(kind, content); err != nil {
		return model.ArtifactVersion{}, err
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	var result model.ArtifactVersion
	err := s.transaction(func() error {
		if err := s.repositoryExists(repositoryID); err != nil {
			return err
		}
		artifact := model.Artifact{ID: model.NewID(), RepositoryID: repositoryID, Name: strings.TrimSpace(name), Kind: kind, CreatedAt: now()}
		if err := s.insertArtifact(artifact); err != nil {
			return err
		}
		var err error
		result, err = s.insertArtifactVersion(artifact, model.ArtifactVersion{ID: model.NewID(), ArtifactID: artifact.ID, RepositoryID: repositoryID, Content: content, CreatedAt: now(), Origin: model.ArtifactOrigin{Kind: "manual"}})

		return err
	})

	return result, err
}

func (s *Store) insertArtifact(artifact model.Artifact) error {
	payload, err := json.Marshal(artifact)
	if err != nil {
		return err
	}

	return s.exec("INSERT INTO artifacts(id, repository_id, payload) VALUES (?, ?, ?)", artifact.ID, artifact.RepositoryID, string(payload))
}

func (s *Store) CreateArtifactVersion(artifactID, expectedHeadVersionID, baseVersionID, content string) (model.ArtifactVersion, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	var result model.ArtifactVersion
	err := s.transaction(func() error {
		artifact, err := s.artifact(artifactID)
		if err != nil {
			return err
		}
		if artifact.HeadVersionID != expectedHeadVersionID {
			return ErrConflict
		}
		if baseVersionID != "" {
			base, err := s.artifactVersion(baseVersionID)
			if err != nil {
				return err
			}
			if base.ArtifactID != artifactID {
				return invalid("исходная версия принадлежит другому артефакту")
			}
		}
		result, err = s.insertArtifactVersion(artifact, model.ArtifactVersion{ID: model.NewID(), ArtifactID: artifact.ID, RepositoryID: artifact.RepositoryID, Content: content, CreatedAt: now(), Origin: model.ArtifactOrigin{Kind: "manual", BaseVersionID: baseVersionID}})

		return err
	})

	return result, err
}

func (s *Store) insertArtifactVersion(artifact model.Artifact, version model.ArtifactVersion) (model.ArtifactVersion, error) {
	if err := safeContent(artifact.Kind, version.Content); err != nil {
		return model.ArtifactVersion{}, err
	}
	if !model.ValidID(version.ID) || version.ArtifactID != artifact.ID || (version.RepositoryID != "" && version.RepositoryID != artifact.RepositoryID) {
		return model.ArtifactVersion{}, invalid("некорректная принадлежность версии артефакта")
	}

	version.RepositoryID = artifact.RepositoryID
	digest := sha256.Sum256([]byte(version.Content))
	hash := hex.EncodeToString(digest[:])
	if version.SHA256 != "" && version.SHA256 != hash {
		return model.ArtifactVersion{}, invalid("неверная контрольная сумма артефакта")
	}
	version.SHA256, version.ByteLength = hash, int64(len(version.Content))
	if version.CreatedAt == "" {
		version.CreatedAt = now()
	}

	originKey := ""
	if version.Origin.Kind == "block" {
		o := version.Origin
		if !model.ValidID(o.RunID) || !model.ValidID(o.NodeID) || !model.ValidID(o.AttemptID) || !model.ValidID(o.DeclarationID) {
			return model.ArtifactVersion{}, invalid("некорректное происхождение артефакта")
		}
		originKey = strings.Join([]string{o.RunID, o.NodeID, o.AttemptID, o.DeclarationID}, "/")
	} else if version.Origin.Kind != "manual" || version.Origin.RunID != "" || version.Origin.NodeID != "" || version.Origin.AttemptID != "" || version.Origin.DeclarationID != "" {
		return model.ArtifactVersion{}, invalid("неверный вид происхождения артефакта")
	}

	rows, err := s.query("SELECT id FROM artifact_versions WHERE id = ? OR (origin_key = ? AND ? != '')", version.ID, originKey, originKey)
	if err != nil {
		return model.ArtifactVersion{}, err
	}
	if len(rows) != 0 {
		old, err := s.artifactVersion(rows[0][0])
		if err != nil {
			return model.ArtifactVersion{}, err
		}
		if old.ID == version.ID && old.ArtifactID == version.ArtifactID && old.Content == version.Content && old.Origin == version.Origin {
			return old, nil
		}

		return model.ArtifactVersion{}, ErrConflict
	}
	rows, err = s.query("SELECT COALESCE(MAX(ordinal), 0) FROM artifact_versions WHERE artifact_id = ?", artifact.ID)
	if err != nil {
		return model.ArtifactVersion{}, err
	}
	previous, err := strconv.ParseInt(rows[0][0], 10, 64)
	if err != nil {
		return model.ArtifactVersion{}, err
	}
	version.Version = previous + 1
	metadata := version
	metadata.Content = ""
	payload, err := json.Marshal(metadata)
	if err != nil {
		return model.ArtifactVersion{}, err
	}
	if err := s.exec("INSERT INTO artifact_versions(id,artifact_id,ordinal,content,payload,origin_key) VALUES(?,?,?,?,?,NULLIF(?,''))", version.ID, artifact.ID, strconv.FormatInt(version.Version, 10), version.Content, string(payload), originKey); err != nil {
		return model.ArtifactVersion{}, err
	}
	artifact.HeadVersionID = version.ID
	payload, err = json.Marshal(artifact)
	if err != nil {
		return model.ArtifactVersion{}, err
	}
	if err := s.exec("UPDATE artifacts SET head_version_id = ?, payload = ? WHERE id = ?", version.ID, string(payload), artifact.ID); err != nil {
		return model.ArtifactVersion{}, err
	}

	return version, nil
}

func (s *Store) EnsureArtifactTargets(repositoryID string, pipeline model.Pipeline) (map[string]string, error) {
	if err := model.ValidateDraft(pipeline); err != nil {
		return nil, invalid(err.Error())
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	result := map[string]string{}
	err := s.transaction(func() error {
		if err := s.repositoryExists(repositoryID); err != nil {
			return err
		}
		for _, node := range pipeline.Nodes {
			for _, declaration := range node.ArtifactOutputs {
				rows, err := s.query("SELECT artifact_id FROM artifact_targets WHERE repository_id=? AND pipeline_id=? AND node_id=? AND declaration_id=?", repositoryID, pipeline.ID, node.ID, declaration.ID)
				if err != nil {
					return err
				}
				var id string
				if len(rows) == 0 {
					id = model.NewID()
					artifact := model.Artifact{ID: id, RepositoryID: repositoryID, Name: declaration.Name, Kind: declaration.Kind, CreatedAt: now()}
					if err := s.insertArtifact(artifact); err != nil {
						return err
					}
					if err := s.exec("INSERT INTO artifact_targets(repository_id,pipeline_id,node_id,declaration_id,artifact_id) VALUES(?,?,?,?,?)", repositoryID, pipeline.ID, node.ID, declaration.ID, id); err != nil {
						return err
					}
				} else {
					id = rows[0][0]
					artifact, err := s.artifact(id)
					if err != nil {
						return err
					}
					if artifact.Kind != declaration.Kind {
						return invalid("тип существующего артефакта изменён: создайте новое объявление")
					}
				}
				result[node.ID+"/"+declaration.ID] = id
			}
		}

		return nil
	})

	return result, err
}

func (s *Store) validateVersionRepository(repositoryID, versionID string) error {
	version, err := s.artifactVersion(versionID)
	if err != nil {
		return err
	}
	if version.RepositoryID != repositoryID {
		return invalid("артефакт принадлежит другому проекту")
	}

	return nil
}
