package get

import (
	"net/http"
	"strconv"

	"flowline/internal/api/http/httpjson"
	"flowline/internal/repository/sqlite"
)

func New(store *sqlite.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		p, err := store.Pipeline(r.PathValue("id"))
		if err != nil {
			httpjson.Error(w, http.StatusInternalServerError, err)
			return
		}

		w.Header().Set("ETag", strconv.Quote(p.UpdatedAt))
		httpjson.Write(w, http.StatusOK, p)
	}
}
