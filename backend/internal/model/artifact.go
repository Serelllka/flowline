package model

import (
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"unicode/utf8"
)

const ArtifactContentLimit = 1 << 20

type ArtifactBinding struct {
	Name          string `json:"name"`
	VersionID     string `json:"versionId,omitempty"`
	NodeID        string `json:"nodeId,omitempty"`
	DeclarationID string `json:"declarationId,omitempty"`
}

type ArtifactDeclaration struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Kind     string `json:"kind"`
	OutputID string `json:"outputId,omitempty"`
	Path     string `json:"path,omitempty"`
}

type ArtifactReference struct {
	DeclarationID string `json:"declarationId,omitempty"`
	Name          string `json:"name"`
	ArtifactID    string `json:"artifactId"`
	VersionID     string `json:"versionId"`
	SHA256        string `json:"sha256"`
}

type ArtifactOrigin struct {
	Kind          string `json:"kind"`
	RunID         string `json:"runId,omitempty"`
	NodeID        string `json:"nodeId,omitempty"`
	AttemptID     string `json:"attemptId,omitempty"`
	DeclarationID string `json:"declarationId,omitempty"`
	BaseVersionID string `json:"baseVersionId,omitempty"`
}

type Artifact struct {
	ID            string `json:"id"`
	RepositoryID  string `json:"repositoryId"`
	Name          string `json:"name"`
	Kind          string `json:"kind"`
	HeadVersionID string `json:"headVersionId"`
	CreatedAt     string `json:"createdAt"`
}

type ArtifactVersion struct {
	ID           string         `json:"id"`
	ArtifactID   string         `json:"artifactId"`
	RepositoryID string         `json:"repositoryId"`
	Version      int64          `json:"version"`
	Content      string         `json:"content,omitempty"`
	SHA256       string         `json:"sha256"`
	ByteLength   int64          `json:"byteLength"`
	CreatedAt    string         `json:"createdAt"`
	Origin       ArtifactOrigin `json:"origin"`
}

type ArtifactPublication struct {
	Version ArtifactVersion `json:"version"`
}

type ProjectContextRevision struct {
	ID           string            `json:"id"`
	RepositoryID string            `json:"repositoryId"`
	Revision     int64             `json:"revision"`
	Instructions string            `json:"instructions"`
	Artifacts    []ArtifactBinding `json:"artifacts"`
	CreatedAt    string            `json:"createdAt"`
}

func ValidArtifactKind(kind string) bool {
	return kind == "text" || kind == "markdown" || kind == "json"
}

func ValidateArtifactContent(kind, content string) error {
	if !ValidArtifactKind(kind) {
		return errors.New("тип артефакта должен быть text, markdown или json")
	}
	if len(content) > ArtifactContentLimit || !utf8.ValidString(content) || strings.ContainsRune(content, '\x00') {
		return errors.New("артефакт должен содержать UTF-8 текст без нулевых символов, не более 1 MiB")
	}
	if kind == "json" && !json.Valid([]byte(content)) {
		return errors.New("артефакт содержит некорректный JSON")
	}

	return nil
}

func ValidateArtifactBindings(bindings []ArtifactBinding, pinnedOnly bool) error {
	if len(bindings) > 100 {
		return errors.New("слишком много входных артефактов")
	}

	seen := make(map[string]bool, len(bindings))
	for _, binding := range bindings {
		if !ValidIdentifier(binding.Name) || IsBuiltinToken(binding.Name) || seen[binding.Name] {
			return fmt.Errorf("некорректное или повторяющееся имя артефакта %q", binding.Name)
		}
		seen[binding.Name] = true
		if binding.VersionID != "" {
			if !ValidID(binding.VersionID) || binding.NodeID != "" || binding.DeclarationID != "" {
				return errors.New("выберите одну конкретную версию артефакта")
			}
		} else if pinnedOnly || !ValidID(binding.NodeID) || !ValidID(binding.DeclarationID) {
			return errors.New("укажите версию артефакта или блок и объявление результата")
		}
	}

	return nil
}

func (n Node) ValidateArtifactConfiguration() error {
	if len(n.ArtifactInputs) > 0 && n.ExecutionType() != "ai" && n.ExecutionType() != "cmd" {
		return errors.New("входные артефакты поддерживают только AI и CMD")
	}
	if err := ValidateArtifactBindings(n.ArtifactInputs, false); err != nil {
		return err
	}
	if len(n.ArtifactOutputs) > 100 || (len(n.ArtifactOutputs) > 0 && n.ExecutionType() == "condition") {
		return errors.New("некорректные объявления артефактов")
	}

	outputs := make(map[string]bool, len(n.Outputs))
	for _, output := range n.Outputs {
		outputs[output.ID] = true
	}
	seen := make(map[string]bool, len(n.ArtifactOutputs))
	for _, declaration := range n.ArtifactOutputs {
		if !ValidID(declaration.ID) || seen[declaration.ID] || strings.TrimSpace(declaration.Name) == "" || len(declaration.Name) > 200 || !ValidArtifactKind(declaration.Kind) {
			return errors.New("некорректное или повторяющееся объявление артефакта")
		}
		seen[declaration.ID] = true
		if (declaration.OutputID == "") == (declaration.Path == "") {
			return errors.New("источник артефакта: один выход или один относительный путь")
		}
		if declaration.OutputID != "" && !outputs[declaration.OutputID] {
			return errors.New("выход артефакта отсутствует в блоке")
		}
		if declaration.Path != "" {
			clean := filepath.Clean(declaration.Path)
			if filepath.IsAbs(declaration.Path) || clean == "." || clean == ".." || strings.HasPrefix(clean, ".."+string(filepath.Separator)) || strings.ContainsRune(declaration.Path, '\x00') {
				return errors.New("некорректный относительный путь артефакта")
			}
		}
	}
	if policy := n.CheckPolicy; policy != nil {
		if n.ExecutionType() != "ai" || policy.DecisionOutputID == policy.FeedbackOutputID || !outputs[policy.DecisionOutputID] || !outputs[policy.FeedbackOutputID] {
			return errors.New("проверяющему AI нужны разные выходы решения и замечаний")
		}
	}

	return nil
}
