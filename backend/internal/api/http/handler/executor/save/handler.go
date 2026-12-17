package save

import (
	"net/http"

	"flowline/internal/api/http/httpjson"
	"flowline/internal/model"
	"flowline/internal/service/run"
)

func New(engine *run.Engine) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var request struct {
			Configs []model.ExecutorConfig `json:"configs"`
		}
		if !httpjson.Read(w, r, &request) {
			return
		}

		if err := engine.ConfigureExecutors(request.Configs); err != nil {
			httpjson.Error(w, 400, err)
			return
		}

		httpjson.Write(w, 200, map[string]any{"configs": engine.ExecutorConfigs(), "executors": engine.ExecutorInfos()})
	}
}
