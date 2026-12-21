package graph

import (
	"encoding/json"
	"fmt"
	"strings"

	"flowline/internal/model"
)

// exactReference accepts one whole reference, never an expression or truthy text.
func exactReference(value string) (string, bool) {
	value = strings.TrimSpace(value)
	match := tokenPattern.FindString(value)
	if match != value || match == "" {
		return "", false
	}

	tokens, err := promptTokens(value)
	if err != nil || len(tokens) != 1 {
		return "", false
	}

	return tokens[0], true
}

func conditionInput(n model.Node) (map[string]json.RawMessage, string, error) {
	if n.InputJSON == nil {
		return nil, "", fmt.Errorf("условие %q: нужен JSON с булевым полем result", n.ID)
	}

	text := strings.TrimSpace(*n.InputJSON)
	if token, ok := exactReference(text); ok {
		return nil, token, nil
	}

	var quoted string
	if json.Unmarshal([]byte(text), &quoted) == nil {
		if token, ok := exactReference(quoted); ok {
			return nil, token, nil
		}
	}

	var object map[string]json.RawMessage
	if err := json.Unmarshal([]byte(text), &object); err != nil || object == nil {
		return nil, "", fmt.Errorf("условие %q: ожидается JSON-объект {\"result\":true} или ссылка на такой объект", n.ID)
	}

	return object, "", nil
}

type stringComparison struct {
	Source   string `json:"source"`
	Operator string `json:"operator"`
	Value    string `json:"value"`
	token    string
}

func comparison(object map[string]json.RawMessage) (*stringComparison, error) {
	if object["result"] != nil || object["operator"] == nil {
		return nil, nil
	}

	var c stringComparison
	if len(object) != 3 || json.Unmarshal(object["operator"], &c.Operator) != nil || (c.Operator != "eq" && c.Operator != "ne") {
		return nil, fmt.Errorf("укажите source, operator (eq или ne) и value")
	}

	if err := json.Unmarshal(object["source"], &c.Source); err != nil {
		return nil, fmt.Errorf("source должен быть ссылкой на результат")
	}
	token, ok := exactReference(c.Source)
	if !ok {
		return nil, fmt.Errorf("source должен быть ссылкой на результат")
	}
	c.token = token

	if json.Unmarshal(object["value"], &c.Value) != nil || string(object["value"]) == "null" {
		return nil, fmt.Errorf("value должно быть строкой")
	}

	return &c, nil
}

// Only source is a reference. A comparison value can contain literal braces.
func rewriteCondition(n model.Node, rewrite func(string) (string, error)) (string, error) {
	object, _, err := conditionInput(n)
	if err != nil {
		return rewrite(*n.InputJSON)
	}

	c, err := comparison(object)
	if err != nil {
		return "", fmt.Errorf("условие %q: %w", n.ID, err)
	}
	if c == nil {
		return rewrite(*n.InputJSON)
	}

	source, err := rewrite(c.Source)
	if err != nil || source == c.Source {
		return *n.InputJSON, err
	}

	c.Source = source
	encoded, err := json.MarshalIndent(c, "", "  ")

	return string(encoded), err
}

func conditionTokens(n model.Node) ([]string, error) {
	object, token, err := conditionInput(n)
	if err != nil {
		return nil, err
	}
	if token != "" {
		return []string{token}, nil
	}

	c, err := comparison(object)
	if err != nil {
		return nil, fmt.Errorf("условие %q: %w", n.ID, err)
	}
	if c != nil {
		return []string{c.token}, nil
	}

	var value any
	if err := json.Unmarshal(object["result"], &value); err != nil {
		return nil, fmt.Errorf("условие %q: отсутствует булево поле result", n.ID)
	}
	if _, ok := value.(bool); ok {
		return nil, nil
	}
	if text, ok := value.(string); ok {
		if token, ok := exactReference(text); ok {
			return []string{token}, nil
		}
	}

	return nil, fmt.Errorf("условие %q: result должен быть true или false, а не строкой или числом", n.ID)
}

// ResolveCondition preserves the resolved JSON object in history and chooses one
// branch. Only an explicit comparison accepts a raw string result.
func ResolveCondition(n model.Node, inputs map[string]string) (json.RawMessage, string, error) {
	object, token, err := conditionInput(n)
	if err != nil {
		return nil, "", err
	}

	c, err := comparison(object)
	if err != nil {
		return nil, "", fmt.Errorf("условие %q: %w", n.ID, err)
	}
	if c != nil {
		actual, exists := inputs[c.token]
		if !exists {
			return nil, "", fmt.Errorf("условие %q: отсутствующий вход {{%s}}", n.ID, c.token)
		}

		// Ignore a single line ending from a command such as echo, retaining the original in history.
		line, crlf := strings.CutSuffix(actual, "\r\n")
		if !crlf {
			line = strings.TrimSuffix(actual, "\n")
		}

		matches := line == c.Value
		if c.Operator == "ne" {
			matches = !matches
		}
		object["source"], _ = json.Marshal(actual)
		object["result"], _ = json.Marshal(matches)
	} else if token != "" {
		value, exists := inputs[token]
		if !exists {
			return nil, "", fmt.Errorf("условие %q: отсутствующий вход {{%s}}", n.ID, token)
		}
		if err := json.Unmarshal([]byte(value), &object); err != nil || object == nil {
			return nil, "", fmt.Errorf("условие %q: вход {{%s}} должен вернуть JSON-объект с булевым result", n.ID, token)
		}
	} else {
		var reference string
		if json.Unmarshal(object["result"], &reference) == nil {
			if token, ok := exactReference(reference); ok {
				value, exists := inputs[token]
				if !exists {
					return nil, "", fmt.Errorf("условие %q: отсутствующий вход {{%s}}", n.ID, token)
				}
				object["result"] = json.RawMessage(value)
			}
		}
	}

	var result any
	if err := json.Unmarshal(object["result"], &result); err != nil {
		return nil, "", fmt.Errorf("условие %q: отсутствует или некорректно поле result", n.ID)
	}
	value, ok := result.(bool)
	if !ok {
		return nil, "", fmt.Errorf("условие %q: result должен быть JSON-значением true или false", n.ID)
	}

	resolved, err := json.MarshalIndent(object, "", "  ")
	if err != nil {
		return nil, "", err
	}
	branch := "no"
	if value {
		branch = "yes"
	}

	return resolved, branch, nil
}

// ActiveEdge excludes repeat control edges and unselected branches from data and
// Git ancestry. The scheduler determines when all predecessors are terminal.
func ActiveEdge(edge model.Edge, runs map[string]*model.NodeRun) bool {
	previous := runs[edge.From]
	return !edge.Loop && previous != nil && previous.Status == "success" && (edge.Branch == "" || edge.Branch == previous.Branch)
}

type RepeatLoop struct {
	Edge          model.Edge
	Body          map[string]bool
	MaxIterations int
}

// ConditionLoops describes disjoint bounded regions in the forward DAG.
func ConditionLoops(p model.Pipeline) ([]RepeatLoop, error) {
	nodes := map[string]model.Node{}
	for _, node := range p.Nodes {
		nodes[node.ID] = node
	}

	forward, reverse := map[string][]string{}, map[string][]string{}
	for _, edge := range p.Edges {
		if !edge.Loop {
			forward[edge.From] = append(forward[edge.From], edge.To)
			reverse[edge.To] = append(reverse[edge.To], edge.From)
		}
	}

	loops := []RepeatLoop{}
	owners := map[string]string{}
	for _, edge := range p.Edges {
		if !edge.Loop {
			continue
		}
		if p.Loop != nil {
			return nil, fmt.Errorf("нельзя одновременно использовать цикл OK/REWORK и обратные связи условий")
		}
		controller, start := nodes[edge.From], nodes[edge.To]
		if controller.ExecutionType() != "condition" || (edge.Branch != "yes" && edge.Branch != "no") || start.ID == "" || start.ExecutionType() == "text" || edge.From == edge.To {
			return nil, fmt.Errorf("некорректная обратная связь %q → %q", edge.From, edge.To)
		}
		if controller.MaxIterations < 1 || controller.MaxIterations > 100 {
			return nil, fmt.Errorf("условие %q: для повтора нужен лимит попыток от 1 до 100", edge.From)
		}

		afterStart, beforeEnd := reachableNodes(edge.To, forward), reachableNodes(edge.From, reverse)
		if !afterStart[edge.From] {
			return nil, fmt.Errorf("повтор %q → %q: нет прямого пути от начала цикла к условию", edge.From, edge.To)
		}

		body := map[string]bool{}
		for id := range afterStart {
			if beforeEnd[id] {
				if owner := owners[id]; owner != "" {
					return nil, fmt.Errorf("циклы %q и %q пересекаются; вложенные циклы и несколько повторов одного условия не поддерживаются", owner, edge.From)
				}
				body[id], owners[id] = true, edge.From
			}
		}
		for _, candidate := range p.Edges {
			if !candidate.Loop && candidate.From == edge.From && candidate.Branch == edge.Branch {
				return nil, fmt.Errorf("условие %q: ветка повтора %s не может иметь обычные выходы", edge.From, edge.Branch)
			}
			if !candidate.Loop && body[candidate.From] && !body[candidate.To] && candidate.From != edge.From {
				return nil, fmt.Errorf("повтор %q: выход из цикла разрешён только через условие", edge.From)
			}
		}

		loops = append(loops, RepeatLoop{Edge: edge, Body: body, MaxIterations: controller.MaxIterations})
	}

	return loops, nil
}

func reachableNodes(start string, edges map[string][]string) map[string]bool {
	seen := map[string]bool{}
	pending := []string{start}
	for len(pending) > 0 {
		id := pending[len(pending)-1]
		pending = pending[:len(pending)-1]
		if seen[id] {
			continue
		}
		seen[id] = true
		pending = append(pending, edges[id]...)
	}

	return seen
}
