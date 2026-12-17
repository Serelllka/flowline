package save

import (
	"net/http"

	"flowline/internal/api/http/httpjson"
	"flowline/internal/model"
	"flowline/internal/repository/sqlite"
)

func New(store *sqlite.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		var input struct {
			ExpectedRevision int64                   `json:"expectedRevision"`
			Instructions     string                  `json:"instructions"`
			Artifacts        []model.ArtifactBinding `json:"artifacts"`
		}
		if !httpjson.Read(w, r, &input) {
			return
		}

		result, err := store.SaveProjectContext(r.PathValue("id"), input.ExpectedRevision, input.Instructions, input.Artifacts)
		if err != nil {
			httpjson.Error(w, http.StatusInternalServerError, err)
			return
		}

		httpjson.Write(w, http.StatusOK, result)
	}
}
