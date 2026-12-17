package add

import (
	"net/http"

	"flowline/internal/api/http/httpjson"
	"flowline/internal/model"
	"flowline/internal/repository/git"
	"flowline/internal/repository/sqlite"
)

func New(store *sqlite.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var request struct {
			Path string `json:"path"`
		}
		if !httpjson.Read(w, r, &request) {
			return
		}

		repo, err := git.InspectRepository(request.Path)
		if err != nil {
			httpjson.Error(w, 400, err)
			return
		}

		existing, err := store.Repositories()
		if err != nil {
			httpjson.Error(w, 500, err)
			return
		}

		for _, item := range existing {
			if item.Path == repo.Path {
				repo.ID = item.ID
				if err := store.SaveRepository(repo); err != nil {
					httpjson.Error(w, 500, err)
					return
				}

				httpjson.Write(w, 200, repo)
				return
			}
		}

		repo.ID = model.NewID()
		if err := store.SaveRepository(repo); err != nil {
			httpjson.Error(w, 500, err)
			return
		}

		httpjson.Write(w, http.StatusCreated, repo)
	}
}
