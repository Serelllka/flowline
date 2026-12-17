// Package composition assembles the exact versioned data passed to a block.
package composition

import (
	"encoding/json"
	"fmt"

	"flowline/internal/model"
	"flowline/internal/service/graph"
)

type VersionReader interface {
	ArtifactVersionByID(string) (model.ArtifactVersion, error)
}

type ArtifactInput struct {
	ArtifactID string `json:"artifactId"`
	VersionID  string `json:"versionId"`
	SHA256     string `json:"sha256"`
	Content    string `json:"content"`
}

// ResolveArtifacts resolves only declared, pinned inputs, never library heads.
func ResolveArtifacts(run model.Run, node model.Node, versions VersionReader) (map[string]ArtifactInput, error) {
	bindings := append([]model.ArtifactBinding{}, node.ArtifactInputs...)
	if run.ProjectContext != nil {
		bindings = append(append([]model.ArtifactBinding{}, run.ProjectContext.Artifacts...), bindings...)
	}

	result := make(map[string]ArtifactInput, len(bindings))
	for _, binding := range bindings {
		if _, exists := result[binding.Name]; exists {
			return nil, fmt.Errorf("повторяющееся имя артефакта %q в общем контексте и входах блока", binding.Name)
		}

		versionID := binding.VersionID
		if binding.NodeID != "" {
			connected := false
			for _, edge := range run.Snapshot.Edges {
				if edge.From == binding.NodeID && edge.To == node.ID && !edge.Loop && graph.ActiveEdge(edge, run.Nodes) {
					connected = true
				}
			}
			previous := run.Nodes[binding.NodeID]
			if !connected || previous == nil || previous.Status != "success" {
				return nil, fmt.Errorf("источник артефакта %q ещё не завершён или не связан с блоком", binding.Name)
			}
			for _, ref := range previous.ArtifactVersions {
				if ref.DeclarationID == binding.DeclarationID {
					versionID = ref.VersionID
					break
				}
			}
		}
		if versionID == "" {
			return nil, fmt.Errorf("версия артефакта %q недоступна", binding.Name)
		}

		version, err := versions.ArtifactVersionByID(versionID)
		if err != nil {
			return nil, fmt.Errorf("артефакт %q: %w", binding.Name, err)
		}
		if version.RepositoryID != run.Context.Repository.ID {
			return nil, fmt.Errorf("артефакт %q принадлежит другому проекту", binding.Name)
		}

		result[binding.Name] = ArtifactInput{ArtifactID: version.ArtifactID, VersionID: version.ID, SHA256: version.SHA256, Content: version.Content}
	}

	return result, nil
}

// Resolve preserves raw numeric tokens from the existing JSON envelope.
func Resolve(run model.Run, node model.Node, inputs map[string]string, versions VersionReader) (json.RawMessage, error) {
	base, err := graph.ResolveInputJSON(run.Snapshot, node, run.Context, run.Nodes, inputs)
	if err != nil {
		return nil, err
	}
	artifacts, err := ResolveArtifacts(run, node, versions)
	if err != nil {
		return nil, err
	}

	var envelope map[string]json.RawMessage
	if err := json.Unmarshal(base, &envelope); err != nil {
		return nil, err
	}
	if run.ProjectContext != nil {
		envelope["projectContext"], err = json.Marshal(run.ProjectContext)
		if err != nil {
			return nil, err
		}
	}
	if len(artifacts) > 0 {
		envelope["artifacts"], err = json.Marshal(artifacts)
		if err != nil {
			return nil, err
		}
	}

	return json.MarshalIndent(envelope, "", "  ")
}

// ValidatePinnedInputs checks project ownership and alias collisions before any
// attempt is admitted; generated bindings are resolved when their producer ends.
func ValidatePinnedInputs(run model.Run, versions VersionReader) error {
	for _, node := range run.Snapshot.Nodes {
		bindings := append([]model.ArtifactBinding{}, node.ArtifactInputs...)
		if run.ProjectContext != nil {
			bindings = append(bindings, run.ProjectContext.Artifacts...)
		}
		names := map[string]bool{}
		for _, binding := range bindings {
			if names[binding.Name] {
				return fmt.Errorf("повторяющееся имя артефакта %q", binding.Name)
			}
			names[binding.Name] = true
			if binding.VersionID == "" {
				continue
			}
			version, err := versions.ArtifactVersionByID(binding.VersionID)
			if err != nil {
				return fmt.Errorf("артефакт %q: %w", binding.Name, err)
			}
			if version.RepositoryID != run.Context.Repository.ID {
				return fmt.Errorf("артефакт %q принадлежит другому проекту", binding.Name)
			}
		}
	}
	return nil
}
