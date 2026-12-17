package graph

import (
	"fmt"
	"strings"

	"flowline/internal/model"
)

// promptOutput resolves the stable binding independently of output names.
func promptOutput(p model.Pipeline, n model.Node) (model.Output, error) {
	source := n.PromptSource
	if n.ExecutionType() != "ai" || source == nil || !model.ValidID(source.NodeID) || !model.ValidID(source.OutputID) {
		return model.Output{}, fmt.Errorf("блок %q: некорректный promptSource; вход prompt доступен только AI", n.ID)
	}

	connected := false
	for _, edge := range p.Edges {
		if edge.From == source.NodeID && edge.To == n.ID && !edge.Loop {
			connected = true
			break
		}
	}
	if !connected {
		return model.Output{}, fmt.Errorf("блок %q: вход prompt требует прямую связь с блоком %q", n.ID, source.NodeID)
	}

	for _, node := range p.Nodes {
		if node.ID != source.NodeID {
			continue
		}

		if output, ok := outputByID(node, source.OutputID); ok {
			return output, nil
		}

		return model.Output{}, fmt.Errorf("блок %q: вход prompt ссылается на отсутствующий результат %q", n.ID, source.OutputID)
	}

	return model.Output{}, fmt.Errorf("блок %q: вход prompt ссылается на отсутствующий блок %q", n.ID, source.NodeID)
}

// ResolvePrompt uses connected output literally; only inline prompts substitute tokens.
func ResolvePrompt(p model.Pipeline, n model.Node, inputs map[string]string, runs map[string]*model.NodeRun) (string, error) {
	if n.PromptSource == nil {
		return RenderPrompt(n.Prompt, inputs)
	}

	output, err := promptOutput(p, n)
	if err != nil {
		return "", err
	}

	active := false
	for _, edge := range p.Edges {
		if edge.From == n.PromptSource.NodeID && edge.To == n.ID && ActiveEdge(edge, runs) {
			active = true
		}
	}
	if !active {
		return "", fmt.Errorf("блок %q: источник prompt не активен в выбранной ветке", n.ID)
	}

	previous := runs[n.PromptSource.NodeID]
	if previous == nil || previous.Status != "success" {
		return "", fmt.Errorf("блок %q: источник prompt ещё не завершён успешно", n.ID)
	}

	prompt, ok := previous.Outputs[output.Name]
	if !ok {
		return "", fmt.Errorf("блок %q: источник prompt не вернул результат %q", n.ID, output.Name)
	}
	if strings.TrimSpace(prompt) == "" {
		return "", fmt.Errorf("блок %q: вход prompt получил пустой текст", n.ID)
	}

	return prompt, nil
}
