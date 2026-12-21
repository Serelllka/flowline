package run

import (
	"fmt"
	"maps"
	"os"
	"sort"

	"flowline/internal/cli/claude"
	"flowline/internal/cli/codex"
	"flowline/internal/cli/process"
	"flowline/internal/client/chatcompletion"
	"flowline/internal/model"
	"flowline/internal/repository/settings"
)

func (e *Engine) executorSnapshot() (map[string]model.Executor, []model.ExecutorConfig) {
	e.mu.Lock()
	registry := maps.Clone(e.executors)
	configs := append([]model.ExecutorConfig{}, e.configs...)
	e.mu.Unlock()

	if profile := e.chatGPT.AutomaticProfile(configs); profile != nil && registry[profile.ID] == nil {
		registry[profile.ID] = e.chatGPT.Executor(*profile)
		configs = append(configs, *profile)
	}

	return registry, configs
}

func (e *Engine) ExecutorInfos() []model.ExecutorInfo {
	registry, configs := e.executorSnapshot()
	byID := make(map[string]model.ExecutorConfig, len(configs))
	for _, config := range configs {
		byID[config.ID] = config
	}

	infos := make([]model.ExecutorInfo, 0, len(registry))
	for _, executor := range registry {
		info := executor.Info()
		if config, ok := byID[info.ID]; ok {
			info.Kind = config.Kind
			info.Model = config.Model
		}
		infos = append(infos, info)
	}

	sort.Slice(infos, func(i, j int) bool { return infos[i].ID < infos[j].ID })
	return infos
}

func (e *Engine) buildExecutors(configs []model.ExecutorConfig) ([]model.Executor, error) {
	if err := model.ValidateExecutorConfigs(configs); err != nil {
		return nil, err
	}
	executors := make([]model.Executor, 0, len(configs))
	for _, config := range configs {
		if config.APIKeyEnv != "" {
			process.RegisterSecret(os.Getenv(config.APIKeyEnv))
		}
		var executor model.Executor
		var err error
		switch config.Kind {
		case "openai-compatible":
			executor, err = chatcompletion.New(config)
		case "codex":
			executor, err = codex.New(config)
		case "claude":
			executor, err = claude.New(config)
		case "chatgpt":
			executor = e.chatGPT.Executor(config)
		}
		if err != nil {
			return nil, err
		}
		executors = append(executors, executor)
	}
	return executors, nil
}

func (e *Engine) ConfigureExecutors(configs []model.ExecutorConfig) error {
	return e.configureExecutors(configs, true)
}

// InitializeExecutors loads startup profiles without rewriting user settings.
func (e *Engine) InitializeExecutors(configs []model.ExecutorConfig) error {
	return e.configureExecutors(configs, false)
}

func (e *Engine) configureExecutors(configs []model.ExecutorConfig, persist bool) error {
	executors, err := e.buildExecutors(configs)
	if err != nil {
		return err
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	if persist {
		if err := settings.SaveExecutors(e.settingsPath, configs); err != nil {
			return err
		}
	}
	e.executors = make(map[string]model.Executor, len(executors))
	for _, executor := range executors {
		e.executors[executor.Info().ID] = executor
	}
	e.configs = append([]model.ExecutorConfig{}, configs...)
	return nil
}

func validateExecutor(node model.Node, executor model.Executor) error {
	if executor == nil {
		return fmt.Errorf("%s: исполнитель %q недоступен", node.Name, node.Executor)
	}

	info := executor.Info()
	if err := node.ValidateExecutorKind(info.Kind); err != nil {
		return fmt.Errorf("%s: %w", node.Name, err)
	}

	if !info.Available {
		if info.Kind == "chatgpt" {
			return fmt.Errorf("%s: %s", node.Name, info.Detail)
		}

		return fmt.Errorf("%s: исполнитель %q недоступен", node.Name, node.Executor)
	}

	if node.ChatGPTMode == "agent" && !info.AgentAvailable {
		return fmt.Errorf("%s: для режима «Агент» установите Codex CLI", node.Name)
	}

	return nil
}

func (e *Engine) ExecutorConfigs() []model.ExecutorConfig {
	e.mu.Lock()
	defer e.mu.Unlock()
	return append([]model.ExecutorConfig{}, e.configs...)
}
