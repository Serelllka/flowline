package start

import (
	"net/http"

	"flowline/internal/api/http/httpjson"
	"flowline/internal/api/http/response"
	"flowline/internal/service/run"
)

func New(engine *run.Engine) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var request struct {
			PipelineID        string  `json:"pipelineId"`
			RepositoryID      string  `json:"repositoryId"`
			Branch            string  `json:"branch"`
			PRNumber          int     `json:"prNumber"`
			ExpectedUpdatedAt *string `json:"expectedUpdatedAt"`
		}
		if !httpjson.Read(w, r, &request) {
			return
		}

		run, err := engine.StartVersion(r.Context(), request.PipelineID, request.RepositoryID, request.Branch, request.PRNumber, request.ExpectedUpdatedAt)
		if err != nil {
			httpjson.Error(w, 400, err)
			return
		}

		httpjson.Write(w, http.StatusCreated, response.NewRun(run))
	}
}
