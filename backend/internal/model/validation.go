package model

import (
	"errors"
	"fmt"
	"math"
	"regexp"
	"strings"
)

var identifierPattern = regexp.MustCompile(`^[a-zA-Z_][a-zA-Z0-9_]*$`)
var nodeIDPattern = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,100}$`)
var chatGPTModelPattern = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$`)

func ValidChatGPTModel(name string) bool { return chatGPTModelPattern.MatchString(name) }

func (n Node) ValidateExecutorKind(kind string) error {
	if kind == "chatgpt" && n.ChatGPTMode == "" {
		return errors.New("выберите режим и модель ChatGPT")
	}

	if kind != "chatgpt" && (n.ChatGPTMode != "" || n.ChatGPTModel != "") {
		return errors.New("для выбранного режима нужен исполнитель ChatGPT")
	}

	return nil
}

func (n Node) ValidateChatGPT() error {
	if n.ChatGPTMode == "" && n.ChatGPTModel == "" {
		return nil
	}

	if n.ExecutionType() != "ai" {
		return errors.New("настройки ChatGPT доступны только для AI-блоков")
	}

	if n.ChatGPTMode != "model" && n.ChatGPTMode != "agent" {
		return errors.New("выберите режим ChatGPT — модель или агент")
	}

	if !ValidChatGPTModel(n.ChatGPTModel) {
		return errors.New("выберите модель ChatGPT")
	}

	return nil
}

func ValidID(value string) bool         { return nodeIDPattern.MatchString(value) }
func ValidIdentifier(value string) bool { return identifierPattern.MatchString(value) }
func IsBuiltinToken(value string) bool {
	switch value {
	case "context", "repository", "branch", "commit", "pull_request", "loop_iteration", "loop_feedback":
		return true
	default:
		return false
	}
}

// Drafts may have unresolved references and missing executor settings, but their
// IDs, coordinates and structure must be safe to render and store.
func ValidateDraft(p Pipeline) error {
	if p.Loop != nil {
		if err := p.Loop.Validate(); err != nil {
			return err
		}
	}

	if !ValidID(p.ID) || strings.TrimSpace(p.Name) == "" {
		return errors.New("invalid pipeline ID or name")
	}
	if !finite(p.Viewport.X) || !finite(p.Viewport.Y) || !finite(p.Viewport.Zoom) {
		return errors.New("invalid viewport")
	}

	nodeTypes := map[string]string{}
	for _, node := range p.Nodes {
		if node.ExecutionType() == "" {
			return fmt.Errorf("unknown node type %q", node.Type)
		}

		if source := node.PromptSource; source != nil {
			if node.ExecutionType() != "ai" || !ValidID(source.NodeID) || !ValidID(source.OutputID) {
				return errors.New("invalid prompt source: only AI blocks accept a node/output binding")
			}
		}

		if !ValidID(node.ID) || nodeTypes[node.ID] != "" {
			return errors.New("invalid or duplicate node ID")
		}
		nodeTypes[node.ID] = node.ExecutionType()
		if err := node.ValidateChatGPT(); err != nil {
			return fmt.Errorf("%s: %w", node.Name, err)
		}
		if err := node.ValidateCondition(); err != nil {
			return err
		}
		if err := node.ValidateArtifactConfiguration(); err != nil {
			return err
		}
		if !finite(node.X) || !finite(node.Y) {
			return errors.New("invalid node position")
		}

		ids, names := map[string]bool{}, map[string]bool{}
		for _, output := range node.Outputs {
			if !node.ValidOutputSource(output) {
				return fmt.Errorf("invalid output source %q for node type %q", output.Source, node.Type)
			}

			if !ValidID(output.ID) || ids[output.ID] {
				return errors.New("invalid or duplicate output ID")
			}
			if !ValidIdentifier(output.Name) || IsBuiltinToken(output.Name) || names[output.Name] {
				return errors.New("invalid, reserved or duplicate output name")
			}
			ids[output.ID], names[output.Name] = true, true
		}
		for alias, source := range node.Inputs {
			if !ValidIdentifier(alias) || IsBuiltinToken(alias) || !ValidID(source.NodeID) || !ValidID(source.OutputID) {
				return errors.New("invalid input binding")
			}
		}
	}

	seenEdges := map[Edge]bool{}
	for _, edge := range p.Edges {
		if nodeTypes[edge.From] == "" || nodeTypes[edge.To] == "" || seenEdges[edge] || edge.From == edge.To {
			return errors.New("invalid or duplicate edge")
		}

		if nodeTypes[edge.To] == "text" {
			return fmt.Errorf("Text-блок %q не принимает входящие связи", edge.To)
		}

		if err := ValidateBranchEdge(nodeTypes[edge.From], edge); err != nil {
			return err
		}

		seenEdges[edge] = true
	}

	return nil
}

func finite(value float64) bool {
	return !math.IsNaN(value) && !math.IsInf(value, 0)
}
