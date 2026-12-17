package pause

import (
	"net/http"

	"flowline/internal/api/http/httpjson"
	"flowline/internal/api/http/response"
	"flowline/internal/service/run"
)

func New(engine *run.Engine) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		result, err := engine.Pause(r.PathValue("id"))
		if err != nil {
			httpjson.Error(w, http.StatusConflict, err)
			return
		}

		httpjson.Write(w, http.StatusOK, response.NewRun(result))
	}
}
