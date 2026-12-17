package validate

import (
	"fmt"
	"net/http"

	"flowline/internal/api/http/httpjson"
	"flowline/internal/model"
	"flowline/internal/service/graph"
	"flowline/internal/service/run"
)

func New(engine *run.Engine) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var p model.Pipeline
		if !httpjson.Read(w, r, &p) {
			return
		}

		issues := graph.ValidateGraph(p)
		kinds := make(map[string]string)
		for _, profile := range engine.ExecutorConfigs() {
			kinds[profile.ID] = profile.Kind
		}
		for _, node := range p.Nodes {
			if node.ExecutionType() != "ai" {
				continue
			}
			if err := node.ValidateExecutorKind(kinds[node.Executor]); err != nil {
				issues = append(issues, fmt.Sprintf("%s: %s", node.Name, err))
			}
		}

		if issues == nil {
			issues = []string{}
		}

		httpjson.Write(w, 200, map[string]any{"errors": issues})
	}
}
