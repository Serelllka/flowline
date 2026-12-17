package versions

import (
	"net/http"

	"flowline/internal/api/http/httpjson"
	"flowline/internal/repository/sqlite"
)

func New(store *sqlite.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		result, err := store.ArtifactVersions(r.PathValue("id"))
		if err != nil {
			httpjson.Error(w, http.StatusInternalServerError, err)
			return
		}

		httpjson.Write(w, http.StatusOK, result)
	}
}
