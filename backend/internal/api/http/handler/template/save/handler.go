package save

import (
	"errors"
	"net/http"

	"flowline/internal/api/http/httpjson"
	"flowline/internal/model"
	"flowline/internal/repository/sqlite"
)

func New(store *sqlite.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		input := "{}"
		template := model.BlockTemplate{InputJSON: &input}
		if !httpjson.Read(w, r, &template) {
			return
		}

		if template.ID != r.PathValue("id") {
			httpjson.Error(w, http.StatusBadRequest, errors.New("ID шаблона не совпадает с адресом запроса"))
			return
		}

		normalized, err := model.NormalizeBlockTemplate(template)
		if err != nil {
			httpjson.Error(w, http.StatusBadRequest, err)
			return
		}

		saved, err := store.SaveTemplate(normalized)
		if err != nil {
			httpjson.Error(w, http.StatusInternalServerError, err)
			return
		}

		httpjson.Write(w, http.StatusOK, saved)
	}
}
