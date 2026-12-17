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

func conditionTokens(n model.Node) ([]string, error) {
	object, token, err := conditionInput(n)
	if err != nil {
		return nil, err
	}
	if token != "" {
		return []string{token}, nil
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
// branch. A referenced result must itself be a JSON boolean; no coercion occurs.
func ResolveCondition(n model.Node, inputs map[string]string) (json.RawMessage, string, error) {
	object, token, err := conditionInput(n)
	if err != nil {
		return nil, "", err
	}
	if token != "" {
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
