package models

import (
	"net/http"

	"flowline/internal/api/http/httpjson"
	"flowline/internal/client/chatgpt"
)

func New(client *chatgpt.Client) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		models, err := client.Models(r.Context())
		if err != nil {
			httpjson.Error(w, http.StatusBadGateway, err)
			return
		}

		httpjson.Write(w, http.StatusOK, map[string]any{"models": models})
	}
}
