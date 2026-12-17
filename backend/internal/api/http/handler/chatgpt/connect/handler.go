package connect

import (
	"net/http"

	"flowline/internal/api/http/httpjson"
	"flowline/internal/client/chatgpt"
)

func New(client *chatgpt.Client) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !httpjson.Read(w, r, &struct{}{}) {
			return
		}

		url, err := client.Connect(r.Context())
		if err != nil {
			httpjson.Error(w, http.StatusBadRequest, err)
			return
		}

		httpjson.Write(w, http.StatusOK, map[string]string{"url": url})
	}
}
