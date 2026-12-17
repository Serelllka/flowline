package graph

import (
	"fmt"

	"flowline/internal/model"
)

// LoopBody returns the nodes on paths from start to end, including both ends.
// Ordinary dependency-cycle validation remains the responsibility of ValidateGraph.
func LoopBody(p model.Pipeline) (map[string]bool, error) {
	if p.Loop == nil {
		return nil, nil
	}

	l := p.Loop
	if err := l.Validate(); err != nil {
		return nil, err
	}

	nodes := make(map[string]model.Node, len(p.Nodes))
	for _, node := range p.Nodes {
		nodes[node.ID] = node
	}

	for _, id := range []string{l.StartNodeID, l.EndNodeID} {
		node, exists := nodes[id]
		if !exists || (node.ExecutionType() != "ai" && node.ExecutionType() != "cmd") {
			return nil, fmt.Errorf("цикл: блок %q должен существовать и иметь тип AI или CMD", id)
		}
	}

	for _, id := range []string{l.VerdictOutputID, l.FeedbackOutputID} {
		if _, exists := outputByID(nodes[l.EndNodeID], id); !exists {
			return nil, fmt.Errorf("цикл: у проверяющего блока нет результата %q", id)
		}
	}

	forward, reverse := map[string][]string{}, map[string][]string{}
	for _, edge := range p.Edges {
		forward[edge.From] = append(forward[edge.From], edge.To)
		reverse[edge.To] = append(reverse[edge.To], edge.From)
	}

	reachable := func(start string, edges map[string][]string) map[string]bool {
		seen := map[string]bool{start: true}
		queue := []string{start}
		for len(queue) > 0 {
			current := queue[0]
			queue = queue[1:]
			for _, next := range edges[current] {
				if !seen[next] {
					seen[next] = true
					queue = append(queue, next)
				}
			}
		}

		return seen
	}

	afterStart, beforeEnd := reachable(l.StartNodeID, forward), reachable(l.EndNodeID, reverse)
	if !afterStart[l.EndNodeID] {
		return nil, fmt.Errorf("цикл: нет пути от %q до %q", l.StartNodeID, l.EndNodeID)
	}

	body := make(map[string]bool)
	for id := range afterStart {
		if beforeEnd[id] {
			body[id] = true
		}
	}

	for _, edge := range p.Edges {
		if body[edge.From] && !body[edge.To] && edge.From != l.EndNodeID {
			return nil, fmt.Errorf("цикл: связь %q → %q обходит проверку; выход из цикла разрешён только через %q", edge.From, edge.To, l.EndNodeID)
		}
	}

	return body, nil
}
