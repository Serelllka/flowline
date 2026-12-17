package preview

import (
	"net/http"

	"flowline/internal/api/http/httpjson"
	"flowline/internal/model"
	"flowline/internal/service/run"
)

func New(engine *run.Engine) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var request model.ContinuationRequest
		if !httpjson.Read(w, r, &request) {
			return
		}

		result, err := engine.PreviewContinuation(r.Context(), r.PathValue("id"), request)
		if err != nil {
			httpjson.Error(w, http.StatusBadRequest, err)
			return
		}

		httpjson.Write(w, http.StatusOK, result)
	}
}
