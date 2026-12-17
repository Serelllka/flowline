package context

import (
	"context"
	"net/http"
	"time"

	"flowline/internal/api/http/httpjson"
	"flowline/internal/cli/process"
	"flowline/internal/model"
	"flowline/internal/repository/git"
	"flowline/internal/repository/sqlite"
)

func New(store *sqlite.Store, provider model.PRProvider) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		repo, err := store.Repository(r.PathValue("id"))
		if err != nil {
			httpjson.Error(w, 404, err)
			return
		}

		ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
		defer cancel()

		branches, err := git.ListBranches(ctx, repo)
		if err != nil {
			httpjson.Error(w, 400, err)
			return
		}

		prs := []model.PullRequest{}
		prError := "Git-провайдер не настроен. Доступен запуск локальной ветки без PR."
		if provider != nil {
			prs, err = provider.List(ctx, repo)
			prError = ""
			if err != nil {
				prs, prError = []model.PullRequest{}, process.Redact(err.Error())
			}
		}

		httpjson.Write(w, 200, map[string]any{"branches": branches, "pullRequests": prs, "prError": prError})
	}
}
