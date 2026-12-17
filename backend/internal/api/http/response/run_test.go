package response

import (
	"encoding/json"
	"strings"
	"testing"

	"flowline/internal/model"
)

func TestAttemptResponsesPreserveExactInputJSON(t *testing.T) {
	input := `{"value":9007199254740993,"exponent":1e400}`
	run := model.Run{Iteration: 2, Nodes: map[string]*model.NodeRun{"dev": {Iteration: 2, InputJSON: json.RawMessage(input)}}, Attempts: map[string][]*model.NodeRun{"dev": {{Iteration: 1, InputJSON: json.RawMessage(input)}, nil}}}

	response := NewRun(run)
	if response.Nodes["dev"].InputJSONText != input || response.Attempts["dev"][0].InputJSONText != input || response.Attempts["dev"][1] != nil {
		t.Fatal("exact input text or nil attempt lost")
	}

	encoded, err := json.Marshal(response)
	if err != nil || strings.Count(string(encoded), `"inputJsonText"`) != 2 || !strings.Contains(string(encoded), "9007199254740993") {
		t.Fatalf("history JSON changed: %s %v", encoded, err)
	}
}

func TestAllPreparedRequestsRetainExactNumericTokens(t *testing.T) {
	requests := []model.PreparedRequest{
		{Sequence: 1, Payload: json.RawMessage(`{"number":9007199254740993}`)},
		{Sequence: 2, Payload: json.RawMessage(`{"number":1e400}`)},
	}
	node := &model.NodeRun{PreparedRequest: &requests[1], PreparedRequests: requests}
	result := NewRun(model.Run{Nodes: map[string]*model.NodeRun{"ai": node}, Attempts: map[string][]*model.NodeRun{"ai": {node}}})
	for _, entry := range []*nodeRun{result.Nodes["ai"], result.Attempts["ai"][0]} {
		if !strings.Contains(entry.PreparedRequestsText, "9007199254740993") || !strings.Contains(entry.PreparedRequestsText, "1e400") || !json.Valid([]byte(entry.PreparedRequestsText)) {
			t.Fatalf("request history lost numeric tokens: %s", entry.PreparedRequestsText)
		}
	}
}
