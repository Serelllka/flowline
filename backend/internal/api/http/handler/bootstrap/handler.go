package bootstrap

import (
	"net/http"

	"flowline/internal/api/http/httpjson"
	"flowline/internal/api/http/response"
	"flowline/internal/repository/sqlite"
	"flowline/internal/service/run"
)

func New(store *sqlite.Store, engine *run.Engine) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		repositories, err := store.Repositories()
		if err != nil {
			httpjson.Error(w, 500, err)
			return
		}

		pipelines, err := store.Pipelines()
		if err != nil {
			httpjson.Error(w, 500, err)
			return
		}

		runs, err := engine.Runs()
		if err != nil {
			httpjson.Error(w, 500, err)
			return
		}

		result := map[string]any{
			"repositories": repositories, "pipelinePreconditions": true,
			"publication": map[string]any{"enabled": true, "detail": "Локальный пакет: diff, описание PR, проверки и релизные заметки. Без push, изменения PR, merge и релиза."},
		}
		if r.URL.Query().Get("runView") == "summary" {
			result["runs"] = response.Summaries(runs)
		} else {
			result["runs"] = response.Runs(runs)
		}

		executors := engine.ExecutorInfos()
		if r.URL.Query().Get("pipelineView") == "summary" {
			summaries := make([]map[string]string, len(pipelines))
			for i, p := range pipelines {
				summaries[i] = map[string]string{"id": p.ID, "name": p.Name, "description": p.Description, "updatedAt": p.UpdatedAt}
			}
			result["pipelines"] = summaries
			for i := range executors {
				executors[i].Detail = ""
			}
		} else {
			templates, err := store.Templates()
			if err != nil {
				httpjson.Error(w, 500, err)
				return
			}
			result["pipelines"] = pipelines
			result["templates"] = templates
		}
		result["executors"] = executors

		httpjson.Write(w, 200, result)
	}
}
