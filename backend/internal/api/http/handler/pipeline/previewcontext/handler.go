package previewcontext

import (
	"errors"
	"fmt"
	"net/http"

	"flowline/internal/api/http/httpjson"
	"flowline/internal/cli/process"
	"flowline/internal/model"
	"flowline/internal/repository/sqlite"
	"flowline/internal/service/graph"
)

type request struct {
	Pipeline                 model.Pipeline `json:"pipeline"`
	RepositoryID             string         `json:"repositoryId"`
	ProjectContextRevisionID string         `json:"projectContextRevisionId,omitempty"`
}

type previewNode struct {
	NodeID     string         `json:"nodeId"`
	Sections   map[string]any `json:"sections"`
	Unresolved []string       `json:"unresolved"`
	Errors     []string       `json:"errors"`
}

func New(store *sqlite.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var req request
		if !httpjson.Read(w, r, &req) {
			return
		}
		if req.Pipeline.ID != r.PathValue("id") {
			httpjson.Error(w, http.StatusBadRequest, errors.New("ID пайплайна не совпадает с маршрутом"))
			return
		}

		project, err := store.ProjectContext(req.RepositoryID)
		if err == nil && req.ProjectContextRevisionID != "" {
			project, err = store.ProjectContextRevision(req.RepositoryID, req.ProjectContextRevisionID)
		}
		if err != nil {
			httpjson.Error(w, http.StatusBadRequest, err)
			return
		}

		nodes := make([]previewNode, 0, len(req.Pipeline.Nodes))
		for _, node := range req.Pipeline.Nodes {
			part := previewNode{NodeID: node.ID, Sections: map[string]any{"projectContext": project}, Unresolved: []string{"Git-контекст фиксируется при запуске"}, Errors: []string{}}
			if node.InputJSON != nil {
				part.Sections["inputJsonTemplate"] = process.Redact(*node.InputJSON)
			}
			switch node.ExecutionType() {
			case "ai":
				if node.PromptSource == nil {
					part.Sections["promptTemplate"] = process.Redact(node.Prompt)
				} else {
					part.Unresolved = append(part.Unresolved, "Промпт из блока "+node.PromptSource.NodeID)
				}
			case "cmd":
				part.Sections["command"] = process.Redact(node.Command)
			case "text":
				part.Sections["text"] = process.Redact(node.Text)
			}
			for _, edge := range req.Pipeline.Edges {
				if edge.To == node.ID {
					part.Unresolved = append(part.Unresolved, "Результаты блока "+edge.From)
				}
			}

			bindings := append(append([]model.ArtifactBinding{}, project.Artifacts...), node.ArtifactInputs...)
			artifacts := map[string]model.ArtifactVersion{}
			seen := map[string]bool{}
			for _, binding := range bindings {
				if seen[binding.Name] {
					part.Errors = append(part.Errors, "Повторяющееся имя артефакта "+binding.Name)
					continue
				}
				seen[binding.Name] = true
				if binding.NodeID != "" {
					part.Unresolved = append(part.Unresolved, fmt.Sprintf("Артефакт %s из блока %s", binding.Name, binding.NodeID))
					continue
				}
				version, err := store.ArtifactVersionByID(binding.VersionID)
				if err != nil {
					part.Errors = append(part.Errors, "Недоступна версия артефакта "+binding.Name)
					continue
				}
				if version.RepositoryID != req.RepositoryID {
					part.Errors = append(part.Errors, "Артефакт "+binding.Name+" принадлежит другому проекту")
					continue
				}
				artifacts[binding.Name] = version
			}
			part.Sections["artifacts"] = artifacts
			nodes = append(nodes, part)
		}

		httpjson.Write(w, http.StatusOK, map[string]any{"nodes": nodes, "errors": graph.ValidateGraph(req.Pipeline)})
	}
}
