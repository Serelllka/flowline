package model

import "fmt"

func (n Node) ValidateCondition() error {
	if n.ExecutionType() != "condition" {
		return nil
	}

	if n.MaxIterations < 0 || n.MaxIterations > 100 {
		return fmt.Errorf("условие %q: лимит попыток должен быть от 1 до 100", n.ID)
	}

	names := map[string]bool{}
	for _, output := range n.Outputs {
		names[output.Name] = true
	}
	if len(n.Outputs) != 2 || !names["yes"] || !names["no"] {
		return fmt.Errorf("условие %q: требуются два фиксированных выхода yes и no", n.ID)
	}

	return nil
}

func ValidateBranchEdge(sourceType string, edge Edge) error {
	if sourceType == "condition" {
		if edge.Branch != "yes" && edge.Branch != "no" {
			return fmt.Errorf("связь %q → %q: выберите выход yes или no", edge.From, edge.To)
		}
	} else if edge.Branch != "" || edge.Loop {
		return fmt.Errorf("связь %q → %q: ветвление и повтор доступны только из блока условия", edge.From, edge.To)
	}

	return nil
}
