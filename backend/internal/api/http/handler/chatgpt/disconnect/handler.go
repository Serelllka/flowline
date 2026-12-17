package disconnect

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

		if err := client.Disconnect(r.Context()); err != nil {
			httpjson.Error(w, http.StatusBadGateway, err)
			return
		}

		httpjson.Write(w, http.StatusOK, client.Status())
	}
}
