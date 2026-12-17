package create

import (
	"net/http"

	"flowline/internal/api/http/httpjson"
	"flowline/internal/repository/sqlite"
)

func New(store *sqlite.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {

		var input struct {
			Name    string `json:"name"`
			Kind    string `json:"kind"`
			Content string `json:"content"`
		}
		if !httpjson.Read(w, r, &input) {
			return
		}

		result, err := store.CreateArtifact(r.PathValue("id"), input.Name, input.Kind, input.Content)
		if err != nil {
			httpjson.Error(w, http.StatusInternalServerError, err)
			return
		}

		httpjson.Write(w, http.StatusCreated, result)
	}
}
