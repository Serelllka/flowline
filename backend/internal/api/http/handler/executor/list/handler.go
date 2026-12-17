package list

import (
	"net/http"

	"flowline/internal/api/http/httpjson"
	"flowline/internal/service/run"
)

type Handler struct {
}

func New(engine *run.Engine) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		httpjson.Write(w, 200, map[string]any{"configs": engine.ExecutorConfigs(), "executors": engine.ExecutorInfos()})
	}
}
