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

		templates, err := store.Templates()
		if err != nil {
			httpjson.Error(w, 500, err)
			return
		}

		var runList any = response.Runs(runs)
		if r.URL.Query().Get("runView") == "summary" {
			runList = response.Summaries(runs)
		}

		httpjson.Write(w, 200, map[string]any{"repositories": repositories, "pipelines": pipelines, "templates": templates, "runs": runList, "executors": engine.ExecutorInfos(), "publication": map[string]any{"enabled": true, "detail": "Локальный пакет: diff, описание PR, проверки и релизные заметки. Без push, изменения PR, merge и релиза."}})
	}
}
