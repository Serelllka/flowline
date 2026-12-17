package response

import (
	"encoding/json"

	"flowline/internal/model"
)

type nodeRun struct {
	*model.NodeRun
	InputJSONText        string `json:"inputJsonText,omitempty"`
	PreparedRequestText  string `json:"preparedRequestText,omitempty"`
	PreparedRequestsText string `json:"preparedRequestsText,omitempty"`
}

func newNodeRun(node *model.NodeRun) *nodeRun {
	if node == nil {
		return nil
	}

	result := &nodeRun{NodeRun: node, InputJSONText: string(node.InputJSON)}
	if node.PreparedRequest != nil {
		if encoded, err := json.Marshal(node.PreparedRequest); err == nil {
			result.PreparedRequestText = string(encoded)
		}
	}
	if len(node.PreparedRequests) > 0 {
		if encoded, err := json.Marshal(node.PreparedRequests); err == nil {
			result.PreparedRequestsText = string(encoded)
		}
	}

	return result
}

type Run struct {
	model.Run
	Nodes    map[string]*nodeRun   `json:"nodes"`
	Attempts map[string][]*nodeRun `json:"attempts,omitempty"`
}

// Keep exact, already-redacted JSON text at the HTTP boundary for history views.
// JavaScript numbers cannot represent every valid JSON number. The original
// object remains available to API consumers; storage keeps only InputJSON.
func NewRun(run model.Run) Run {
	response := Run{Run: run}
	if run.Nodes != nil {
		response.Nodes = make(map[string]*nodeRun, len(run.Nodes))
		for id, node := range run.Nodes {
			if node == nil {
				response.Nodes[id] = nil
				continue
			}

			response.Nodes[id] = newNodeRun(node)
		}
	}

	if run.Attempts != nil {
		response.Attempts = make(map[string][]*nodeRun, len(run.Attempts))
		for id, attempts := range run.Attempts {
			response.Attempts[id] = make([]*nodeRun, len(attempts))
			for i, node := range attempts {
				if node != nil {
					response.Attempts[id][i] = newNodeRun(node)
				}
			}
		}
	}

	return response
}

func Runs(runs []model.Run) []Run {
	if runs == nil {
		return nil
	}

	responses := make([]Run, len(runs))
	for i, run := range runs {
		responses[i] = NewRun(run)
	}

	return responses
}
