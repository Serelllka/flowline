package status

import (
	"net/http"

	"flowline/internal/api/http/httpjson"
	"flowline/internal/client/chatgpt"
)

func New(client *chatgpt.Client) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		httpjson.Write(w, http.StatusOK, client.Status())
	}
}
