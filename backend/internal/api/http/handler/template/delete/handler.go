package delete

import (
	"errors"
	"net/http"

	"flowline/internal/api/http/httpjson"
	"flowline/internal/model"
	"flowline/internal/repository/sqlite"
)

func New(store *sqlite.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !model.ValidID(r.PathValue("id")) {
			httpjson.Error(w, http.StatusBadRequest, errors.New("некорректный ID шаблона"))
			return
		}

		if err := store.DeleteTemplate(r.PathValue("id")); err != nil {
			httpjson.Error(w, http.StatusInternalServerError, err)
			return
		}

		httpjson.Write(w, http.StatusOK, map[string]bool{"deleted": true})
	}
}
