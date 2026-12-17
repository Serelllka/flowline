package renameoutput

import (
	"net/http"

	"flowline/internal/api/http/httpjson"
	"flowline/internal/model"
	"flowline/internal/service/graph"
)

func New() http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var request struct {
			Pipeline model.Pipeline `json:"pipeline"`
			NodeID   string         `json:"nodeId"`
			OutputID string         `json:"outputId"`
			Name     string         `json:"name"`
		}
		if !httpjson.Read(w, r, &request) {
			return
		}

		if err := graph.RenameOutput(&request.Pipeline, request.NodeID, request.OutputID, request.Name); err != nil {
			httpjson.Error(w, 400, err)
			return
		}

		httpjson.Write(w, 200, request.Pipeline)
	}
}
