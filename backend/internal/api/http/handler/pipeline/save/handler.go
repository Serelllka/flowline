package save

import (
	"errors"
	"net/http"
	"strings"
	"time"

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

		p.UpdatedAt = time.Now().UTC().Format(time.RFC3339Nano)
		if err := store.SavePipeline(p); err != nil {
			httpjson.Error(w, 400, err)
			return
		}

		httpjson.Write(w, 200, p)
	}
}
