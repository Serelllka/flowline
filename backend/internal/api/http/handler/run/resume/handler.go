package resume

import (
	"net/http"

	"flowline/internal/api/http/httpjson"
	"flowline/internal/api/http/response"
	"flowline/internal/model"
	"flowline/internal/service/run"
)

func New(engine *run.Engine) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var request model.ContinuationRequest
		if !httpjson.Read(w, r, &request) {
			return
		}

		result, err := engine.Continue(r.Context(), r.PathValue("id"), request)
		if err != nil {
			httpjson.Error(w, http.StatusBadRequest, err)
			return
		}

		httpjson.Write(w, http.StatusCreated, response.NewRun(result))
	}
}
