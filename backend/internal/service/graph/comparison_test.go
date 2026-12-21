package graph

import (
	"encoding/json"
	"strings"
	"testing"

	"flowline/internal/model"
)

func TestCompareString(t *testing.T) {
	for _, tc := range []struct{ op, actual, branch string }{
		{"eq", "OK", "yes"}, {"eq", "OK\r\n", "yes"}, {"eq", "OK\n", "yes"},
		{"eq", "OK\n\n", "no"}, {"eq", "ok", "no"}, {"eq", "OK ", "no"},
		{"ne", "OK", "no"}, {"ne", "REWORK", "yes"},
	} {
		node := conditionFixture(`{"source":"{{source.result}}","operator":"` + tc.op + `","value":"OK"}`)
		tokens, err := conditionTokens(node)
		if err != nil || len(tokens) != 1 || tokens[0] != "source.result" {
			t.Fatalf("tokens=%v err=%v", tokens, err)
		}

		data, branch, err := ResolveCondition(node, map[string]string{"source.result": tc.actual})
		var resolved struct {
			Source, Operator, Value string
			Result                  bool
		}
		if err != nil || branch != tc.branch || json.Unmarshal(data, &resolved) != nil || resolved.Source != tc.actual || resolved.Result != (branch == "yes") || resolved.Operator != tc.op || resolved.Value != "OK" {
			t.Fatalf("input=%q, %s: got %s %s %v", tc.actual, tc.op, branch, data, err)
		}
	}
}

func TestRejectInvalidComparison(t *testing.T) {
	for _, input := range []string{
		`{"source":"{{source.result}}","operator":"unknown","value":"OK"}`,
		`{"source":"{{source.result}}","operator":"eq","value":null}`,
		`{"source":"{{source.result}}","operator":"eq"}`,
		`{"source":"literal","operator":"ne","value":"OK"}`,
		`{"source":"{{source.result}}","operator":"eq","value":"OK","extra":1}`,
	} {
		n := conditionFixture(input)
		if _, err := conditionTokens(n); err == nil {
			t.Fatalf("validation accepted %s", input)
		}
		if _, _, err := ResolveCondition(n, nil); err == nil {
			t.Fatalf("execution accepted %s", input)
		}
	}

	n := conditionFixture(`{"source":"{{source.result}}","operator":"ne","value":"OK"}`)
	if _, _, err := ResolveCondition(n, nil); err == nil {
		t.Fatal("missing source accepted")
	}
}

func TestComparisonRenamePreservesLiteral(t *testing.T) {
	p := model.Pipeline{ID: "p", Name: "Check", Nodes: []model.Node{
		{ID: "source", Type: "text", Name: "Text", Outputs: []model.Output{{ID: "out", Name: "result"}}},
		conditionFixture(`{"source":"{{source.result}}","operator":"eq","value":"{{source.result}}"}`),
	}, Edges: []model.Edge{{From: "source", To: "choice"}}}
	if err := RenameOutput(&p, "source", "out", "decision"); err != nil {
		t.Fatal(err)
	}
	if problems := ValidateGraph(p); len(problems) > 0 {
		t.Fatal(problems)
	}
	data, branch, err := ResolveCondition(p.Nodes[1], map[string]string{"source.decision": "{{source.result}}"})
	if err != nil || branch != "yes" || !strings.Contains(string(data), "{{source.result}}") {
		t.Fatalf("%s %s %v", data, branch, err)
	}
}
