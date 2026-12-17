package cancel

import (
	"net/http"

	"flowline/internal/api/http/httpjson"
	"flowline/internal/api/http/response"
	"flowline/internal/service/run"
)

func New(engine *run.Engine) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		run, err := engine.Cancel(r.PathValue("id"))
		if err != nil {
			httpjson.Error(w, 404, err)
			return
		}

		httpjson.Write(w, 200, response.NewRun(run))
	}
}
