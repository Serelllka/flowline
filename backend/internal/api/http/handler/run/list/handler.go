package list

import (
	"net/http"

	"flowline/internal/api/http/httpjson"
	"flowline/internal/api/http/response"
	"flowline/internal/service/run"
)

func New(engine *run.Engine) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		runs, err := engine.Runs()
		if err != nil {
			httpjson.Error(w, 500, err)
			return
		}

		if r.URL.Query().Get("view") == "summary" {
			httpjson.Write(w, 200, response.Summaries(runs))
			return
		}

		httpjson.Write(w, 200, response.Runs(runs))
	}
}
