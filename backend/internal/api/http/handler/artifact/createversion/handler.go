package createversion

import (
	"net/http"

	"flowline/internal/api/http/httpjson"
	"flowline/internal/repository/sqlite"
)

func New(store *sqlite.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		var input struct {
			Content               string `json:"content"`
			ExpectedHeadVersionID string `json:"expectedHeadVersionId"`
			BaseVersionID         string `json:"baseVersionId"`
		}
		if !httpjson.Read(w, r, &input) {
			return
		}

		result, err := store.CreateArtifactVersion(r.PathValue("id"), input.ExpectedHeadVersionID, input.BaseVersionID, input.Content)
		if err != nil {
			httpjson.Error(w, http.StatusInternalServerError, err)
			return
		}

		httpjson.Write(w, http.StatusCreated, result)
	}
}
