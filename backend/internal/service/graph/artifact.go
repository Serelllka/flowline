package graph

import (
	"flowline/internal/model"
	"fmt"
)

func validateArtifactLinks(p model.Pipeline) []string {
	var issues []string
	for _, node := range p.Nodes {
		for _, binding := range node.ArtifactInputs {
			if binding.NodeID == "" {
				continue
			}
			connected, declared := false, false
			for _, edge := range p.Edges {
				if !edge.Loop && edge.From == binding.NodeID && edge.To == node.ID {
					connected = true
				}
			}
			for _, source := range p.Nodes {
				if source.ID == binding.NodeID {
					for _, declaration := range source.ArtifactOutputs {
						if declaration.ID == binding.DeclarationID {
							declared = true
						}
					}
				}
			}
			if !connected || !declared {
				issues = append(issues, fmt.Sprintf("Блок %q: артефакт %q требует прямую связь с объявленным артефактом предшественника", node.ID, binding.Name))
			}
		}
	}
	return issues
}
