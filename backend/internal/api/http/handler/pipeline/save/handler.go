package save

import (
	"errors"
	"net/http"
	"strconv"
	"strings"

	"flowline/internal/api/http/httpjson"
	"flowline/internal/model"
	"flowline/internal/repository/sqlite"
)

func New(store *sqlite.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var p model.Pipeline
		if !httpjson.Read(w, r, &p) {
			return
		}

		if p.ID != r.PathValue("id") || p.ID == "" || strings.TrimSpace(p.Name) == "" || len(p.Name) > 200 || len(p.Nodes) > 100 || len(p.Edges) > 1000 {
			httpjson.Error(w, 400, errors.New("неверные ID, название или размер пайплайна"))
			return
		}

		expected, err := precondition(r.Header)
		if err != nil {
			httpjson.Error(w, http.StatusBadRequest, err)
			return
		}

		saved, err := store.SavePipelineVersion(p, expected)
		if err != nil {
			httpjson.Error(w, 400, err)
			return
		}

		w.Header().Set("ETag", strconv.Quote(saved.UpdatedAt))
		httpjson.Write(w, http.StatusOK, saved)
	}
}

func precondition(headers http.Header) (*string, error) {
	match, absent := headers.Values("If-Match"), headers.Values("If-None-Match")
	if len(match)+len(absent) == 0 {
		return nil, nil
	}
	if len(absent) == 1 && len(match) == 0 && absent[0] == "*" {
		return new(string), nil
	}

	if len(match) == 1 && len(absent) == 0 {
		value := match[0]
		if len(value) > 2 && value[0] == '"' && value[len(value)-1] == '"' && !strings.ContainsAny(value[1:len(value)-1], "\" ,\t") {
			version := value[1 : len(value)-1]
			return &version, nil
		}
	}

	return nil, errors.New("укажите If-None-Match: * или один If-Match с версией в кавычках")
}
