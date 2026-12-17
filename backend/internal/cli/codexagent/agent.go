package codexagent

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"flowline/internal/cli/process"
)

const provider = "openai_chatgpt_plan"

var (
	ErrUnauthorized = errors.New("Codex не смог подтвердить доступ к ChatGPT. Проверьте подключение и повторите блок")
	ErrUsageLimit   = errors.New("достигнут лимит использования ChatGPT")
)

func Run(ctx context.Context, cwd, prompt, modelName, schema, token string, log func(string)) (string, error) {
	if token == "" {
		return "", ErrUnauthorized
	}
	if modelName == "" || !json.Valid([]byte(schema)) || !filepath.IsAbs(cwd) {
		return "", errors.New("для агента нужны модель, рабочая папка и JSON-схема")
	}

	home, err := os.MkdirTemp("", "flowline-codex-agent-")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(home)

	path := os.Getenv("PATH")
	env := []string{"PATH=" + path, "HOME=" + home, "CODEX_HOME=" + home, "ACCESS_TOKEN=" + token}
	args := []string{"codex", "app-server", "--listen", "stdio://",
		"-c", `model_provider="openai_chatgpt_plan"`,
		"-c", `model_providers.openai_chatgpt_plan.name="ChatGPT plan"`,
		"-c", `model_providers.openai_chatgpt_plan.base_url="https://api.openai.com/v1"`,
		"-c", `model_providers.openai_chatgpt_plan.env_key="ACCESS_TOKEN"`,
		"-c", `model_providers.openai_chatgpt_plan.wire_api="responses"`,
		"-c", "model_providers.openai_chatgpt_plan.requires_openai_auth=false",
		"-c", "model_providers.openai_chatgpt_plan.supports_websockets=false",
		"-c", `shell_environment_policy.inherit="none"`,
		"-c", fmt.Sprintf(`shell_environment_policy.set={PATH=%q,HOME=%q}`, path, home),
		"-c", `shell_environment_policy.exclude=["ACCESS_TOKEN"]`,
		"-c", `mcp_servers={}`, "-c", `hooks={}`,
		"-c", `features.tool_search=false`,
		"-c", `features.shell_snapshot=false`,
		"-c", fmt.Sprintf(`projects.%q.trust_level="untrusted"`, cwd),
	}

	var result string
	err = process.RunDuplex(ctx, home, args, env, func(in io.Writer, out io.Reader) error {
		var err error
		result, err = exchange(in, out, cwd, prompt, modelName, json.RawMessage(schema), log)
		return err
	})
	if err != nil {
		return "", fmt.Errorf("Codex app-server: %w", err)
	}
	if strings.Contains(result, token) {
		return "", errors.New("Codex вернул данные авторизации, результат заблокирован")
	}

	return result, nil
}
