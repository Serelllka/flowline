package model

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"
)

// TemplateOutput describes an output slot. Each inserted block gets fresh IDs.
type TemplateOutput struct {
	Key    string `json:"key,omitempty"`
	Name   string `json:"name"`
	Source string `json:"source,omitempty"`
	Format string `json:"format,omitempty"`
}

type TemplateArtifactDeclaration struct {
	Key       string `json:"key"`
	Name      string `json:"name"`
	Kind      string `json:"kind"`
	OutputKey string `json:"outputKey,omitempty"`
	Path      string `json:"path,omitempty"`
}

type TemplateCheckPolicy struct {
	DecisionOutputKey string `json:"decisionOutputKey"`
	FeedbackOutputKey string `json:"feedbackOutputKey"`
}

// BlockTemplate contains reusable configuration, never graph bindings or position.
type BlockTemplate struct {
	ArtifactOutputs []TemplateArtifactDeclaration `json:"artifactOutputs,omitempty"`
	CheckPolicy     *TemplateCheckPolicy          `json:"checkPolicy,omitempty"`
	ID              string                        `json:"id"`
	Name            string                        `json:"name"`
	Type            string                        `json:"type"`
	Executor        string                        `json:"executor,omitempty"`
	ChatGPTMode     string                        `json:"chatgptMode,omitempty"`
	ChatGPTModel    string                        `json:"chatgptModel,omitempty"`
	Prompt          string                        `json:"prompt,omitempty"`
	Command         string                        `json:"command,omitempty"`
	Text            string                        `json:"text,omitempty"`
	InputJSON       *string                       `json:"inputJson"`
	Outputs         []TemplateOutput              `json:"outputs"`
	UpdatedAt       string                        `json:"updatedAt"`
}

// NormalizeBlockTemplate checks standalone configuration without resolving graph
// references or requiring the saved executor profile to be currently available.
func NormalizeBlockTemplate(template BlockTemplate) (BlockTemplate, error) {
	if !ValidID(template.ID) || strings.TrimSpace(template.Name) == "" || len(template.Name) > 200 {
		return BlockTemplate{}, errors.New("укажите корректный ID и название шаблона до 200 байт")
	}

	settings := Node{Type: template.Type, ChatGPTMode: template.ChatGPTMode, ChatGPTModel: template.ChatGPTModel}
	if err := settings.ValidateChatGPT(); err != nil {
		return BlockTemplate{}, err
	}

	switch template.Type {
	case "ai":
		if !ValidID(template.Executor) || strings.TrimSpace(template.Prompt) == "" {
			return BlockTemplate{}, errors.New("AI-шаблону нужны исполнитель и промпт")
		}
		template.Command, template.Text = "", ""
	case "cmd":
		if strings.TrimSpace(template.Command) == "" || strings.ContainsRune(template.Command, '\x00') {
			return BlockTemplate{}, errors.New("CMD-шаблону нужен непустой Bash-скрипт без нулевых символов")
		}

		template.Executor, template.Prompt, template.Text = "", "", ""
	case "text":
		if len(template.Outputs) != 1 {
			return BlockTemplate{}, errors.New("Text-шаблон должен содержать один выход")
		}

		template.Executor, template.Prompt, template.Command = "", "", ""
		input := "{}"
		template.InputJSON = &input
	default:
		return BlockTemplate{}, errors.New("тип шаблона должен быть ai, cmd или text")
	}

	if template.InputJSON == nil {
		return BlockTemplate{}, errors.New("inputJson должен содержать текст JSON-объекта")
	}

	var input map[string]json.RawMessage
	if err := json.Unmarshal([]byte(*template.InputJSON), &input); err != nil || input == nil {
		return BlockTemplate{}, errors.New("inputJson должен содержать корректный JSON-объект")
	}

	if len(template.Outputs) == 0 || len(template.Outputs) > 100 {
		return BlockTemplate{}, errors.New("шаблон должен содержать от 1 до 100 выходов")
	}

	outputs := make([]TemplateOutput, len(template.Outputs))
	names := make(map[string]bool, len(template.Outputs))
	node := Node{Type: template.Type}
	for i, output := range template.Outputs {
		if !ValidIdentifier(output.Name) || len(output.Name) > 80 || IsBuiltinToken(output.Name) || names[output.Name] {
			return BlockTemplate{}, fmt.Errorf("некорректное, зарезервированное или повторяющееся имя выхода %q", output.Name)
		}

		source := Output{Name: output.Name, Source: output.Source, Format: output.Format}
		if !node.ValidOutputSource(source) {
			return BlockTemplate{}, fmt.Errorf("некорректный источник выхода %q", output.Name)
		}

		if template.Type == "cmd" {
			output.Source = source.StreamSource()
		}

		names[output.Name] = true
		outputs[i] = output
	}

	keys := make(map[string]bool)
	for _, output := range outputs {
		if output.Key != "" {
			if !ValidID(output.Key) || keys[output.Key] {
				return BlockTemplate{}, errors.New("invalid or duplicate template output key")
			}
			keys[output.Key] = true
		}
		node.Outputs = append(node.Outputs, Output{ID: output.Key, Name: output.Name})
	}
	for _, declaration := range template.ArtifactOutputs {
		if declaration.OutputKey != "" && !keys[declaration.OutputKey] {
			return BlockTemplate{}, errors.New("unknown template artifact output key")
		}
		node.ArtifactOutputs = append(node.ArtifactOutputs, ArtifactDeclaration{ID: declaration.Key, Name: declaration.Name, Kind: declaration.Kind, OutputID: declaration.OutputKey, Path: declaration.Path})
	}
	if template.CheckPolicy != nil {
		node.CheckPolicy = &CheckPolicy{DecisionOutputID: template.CheckPolicy.DecisionOutputKey, FeedbackOutputID: template.CheckPolicy.FeedbackOutputKey}
	}
	if err := node.ValidateArtifactConfiguration(); err != nil {
		return BlockTemplate{}, err
	}

	template.Name = strings.TrimSpace(template.Name)
	template.Outputs = outputs

	return template, nil
}
