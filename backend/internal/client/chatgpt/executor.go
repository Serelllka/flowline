package chatgpt

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"flowline/internal/cli/codexagent"
	"flowline/internal/cli/process"
	"flowline/internal/model"
)

type Executor struct {
	client *Client
	config model.ExecutorConfig
}

// AutomaticProfile makes the OAuth connection usable without writing settings.
// Explicit ChatGPT profiles keep their original IDs and names.
func (c *Client) AutomaticProfile(configs []model.ExecutorConfig) *model.ExecutorConfig {
	if !c.account.Status().Connected || len(configs) >= model.MaxExecutorProfiles {
		return nil
	}

	used := make(map[string]bool, len(configs))
	for _, profile := range configs {
		if profile.Kind == "chatgpt" {
			return nil
		}
		used[profile.ID] = true
	}

	id := "chatgpt"
	for suffix := 2; used[id]; suffix++ {
		id = fmt.Sprintf("chatgpt-%d", suffix)
	}

	return &model.ExecutorConfig{ID: id, Kind: "chatgpt", Name: "ChatGPT"}
}

func (c *Client) Executor(config model.ExecutorConfig) *Executor {
	return &Executor{client: c, config: config}
}

func (e *Executor) Info() model.ExecutorInfo {
	status := e.client.Status()
	info := model.ExecutorInfo{
		Kind: "chatgpt", ID: e.config.ID, Name: e.config.Name,
		Available: status.Connected, AgentAvailable: status.AgentAvailable,
	}
	if !status.Connected {
		info.Detail = "Подключите ChatGPT в разделе «Исполнители»"
	}

	return info
}

func (e *Executor) Execute(ctx context.Context, node model.Node, cwd, prompt string, log func(string)) (map[string]string, int, error) {
	if err := node.ValidateChatGPT(); err != nil {
		return nil, -1, err
	}
	if node.ChatGPTMode == "" {
		return nil, -1, errors.New("выберите режим и модель ChatGPT")
	}

	schema, err := model.ExecutorOutputSchema(node)
	if err != nil {
		return nil, -1, err
	}

	ctx, done := e.client.track(ctx)
	defer done()
	var result string
	if node.ChatGPTMode == "agent" {
		result, err = e.client.agent(ctx, cwd, prompt, node.ChatGPTModel, schema, log)
	} else {
		result, err = e.client.complete(ctx, prompt, node.ChatGPTModel, schema, log)
	}
	if ctx.Err() != nil {
		return nil, -1, context.Cause(ctx)
	}
	if err != nil {
		return nil, -1, err
	}

	outputs, err := model.ParseNamedOutputs(node, result, false)
	if err != nil {
		return nil, -1, fmt.Errorf("результат ChatGPT: %w", err)
	}

	return outputs, 0, nil
}

func (c *Client) complete(ctx context.Context, prompt, name, schema string, log func(string)) (string, error) {
	body, err := json.Marshal(map[string]any{
		"model": name, "store": false, "stream": true,
		"instructions": "Follow the supplied task. Return a JSON object with the named string outputs required by the schema. You have no file or tool access.",
		"input":        []map[string]string{{"role": "user", "content": prompt}},
		"text": map[string]any{"format": map[string]any{
			"type": "json_schema", "name": "flowline_outputs", "strict": true, "schema": json.RawMessage(schema),
		}},
	})
	if err != nil {
		return "", err
	}

	if err := process.RecordPreparedRequest(ctx, model.PreparedRequest{
		Kind: "chatgpt-model", Sequence: 1, Model: name, Payload: body,
	}); err != nil {
		return "", err
	}

	if log != nil {
		log("ChatGPT · Модель · " + name + "\n")
	}
	res, err := c.request(ctx, http.MethodPost, "/responses", body)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()

	text, err := readStream(res.Body, res.Header.Get("X-Request-Id"))
	if ctx.Err() != nil {
		return "", ctx.Err()
	}

	return text, err
}

func (c *Client) agent(ctx context.Context, cwd, prompt, name, schema string, log func(string)) (string, error) {
	if err := process.RecordPreparedRequest(ctx, model.PreparedRequest{
		Kind: "chatgpt-agent", Sequence: 1, Model: name, Stdin: prompt, OutputSchema: json.RawMessage(schema),
	}); err != nil {
		return "", err
	}

	token, err := c.account.AgentToken(ctx)
	if err != nil {
		return "", err
	}
	if token == "" {
		return "", errors.New("подключите ChatGPT в настройках исполнителей")
	}

	emit := func(s string) {
		if log != nil {
			log(process.Redact(strings.ReplaceAll(s, token, "[REDACTED]")))
		}
	}
	emit("ChatGPT · Агент · " + name + "\n")
	result, err := c.runAgent(ctx, cwd, prompt, name, schema, token, emit)
	switch {
	case errors.Is(err, codexagent.ErrUsageLimit):
		return "", ErrUsageLimit
	case errors.Is(err, codexagent.ErrUnauthorized):
		// Do not replay an agent turn that may already have modified files.
		if _, refreshErr := c.account.Refresh(ctx, token); refreshErr != nil {
			return "", refreshErr
		}

		return "", errors.New("сессия ChatGPT обновлена. Продолжите с этого блока")
	case err != nil:
		return "", errors.New(process.Redact(strings.ReplaceAll(err.Error(), token, "[REDACTED]")))
	case strings.Contains(result, token):
		return "", errors.New("ответ агента содержит данные авторизации")
	}

	return result, nil
}
