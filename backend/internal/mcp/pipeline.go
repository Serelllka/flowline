package mcp

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
)

func pipelineResult(data any, pipelineID string) (object, error) {
	graph := pick(data, "id name description nodes edges viewport loop updatedAt")
	if graph["id"] != pipelineID || graph["updatedAt"] == nil || graph["nodes"] == nil {
		return nil, errors.New("Flowline не вернул запрошенную версию графа")
	}
	if graph["edges"] == nil {
		graph["edges"] = []any{}
	}
	if maskedConfig(graph) {
		graph["redacted"] = true
	}

	return graph, nil
}

func (c *client) pipeline(ctx context.Context, args object) (any, error) {
	pid := args["pipelineId"].(string)
	data, err := c.get(ctx, "pipelines/"+pid)
	if err != nil {
		return nil, err
	}

	return pipelineResult(data, pid)
}

// Inspect the stored version, even if a caller removed the marker from its copy.
// The service checks that same version atomically when saving or starting.
func (c *client) checkVersion(ctx context.Context, pid, expected string) error {
	value, err := c.pipeline(ctx, object{"pipelineId": pid})
	if err != nil {
		return err
	}
	graph := asObject(value)
	if graph["updatedAt"] != expected {
		return errors.New("Flowline HTTP 412: версия пайплайна изменилась. Перечитайте граф и проверьте изменения")
	}
	if graph["redacted"] == true {
		return errMasked
	}

	return nil
}

func (c *client) problems(ctx context.Context, p object) ([]any, error) {
	data, err := c.post(ctx, "pipelines/"+p["id"].(string)+"/validate", p)
	if err != nil {
		return nil, err
	}
	issues, ok := asObject(data)["errors"].([]any)
	if !ok {
		return nil, errors.New("Flowline не подтвердил результат проверки графа")
	}
	name, _ := p["name"].(string)
	if strings.TrimSpace(name) == "" || len(name) > 200 {
		issues = append(issues, "Укажите имя пайплайна до 200 байт.")
	}
	nodes, _ := p["nodes"].([]any)
	edges, _ := p["edges"].([]any)
	if len(nodes) > 100 || len(edges) > 1000 {
		issues = append(issues, "Допускается до 100 блоков и 1000 связей.")
	}

	return issues, nil
}

func (c *client) validate(ctx context.Context, args object) (any, error) {
	issues, err := c.problems(ctx, asObject(args["pipeline"]))
	if err != nil {
		return nil, err
	}

	return object{"valid": len(issues) == 0, "errors": issues}, nil
}

func (c *client) previewContext(ctx context.Context, args object) (any, error) {
	pid := asObject(args["pipeline"])["id"].(string)
	data, err := c.post(ctx, "pipelines/"+pid+"/preview-context", args)
	if err != nil {
		return nil, err
	}

	return pick(data, "nodes errors"), nil
}

func (c *client) save(ctx context.Context, args object) (any, error) {
	p := asObject(args["pipeline"])
	pid := p["id"].(string)
	info, err := c.bootstrap(ctx)
	if err != nil {
		return nil, err
	}
	if info["pipelinePreconditions"] != true {
		return nil, errors.New("сервис не поддерживает атомарную проверку версии. Обновите Flowline перед сохранением")
	}

	headers := make(http.Header)
	if expected, ok := args["expectedUpdatedAt"].(string); ok {
		if previous, _ := p["updatedAt"].(string); previous != "" && previous != expected {
			return nil, errors.New("pipeline.updatedAt не совпадает с expectedUpdatedAt. Перечитайте граф")
		}
		if err := c.checkVersion(ctx, pid, expected); err != nil {
			return nil, err
		}
		headers.Set("If-Match", strconv.Quote(expected))
	} else {
		headers.Set("If-None-Match", "*")
	}

	issues, err := c.problems(ctx, p)
	if err != nil {
		return nil, err
	}
	if len(issues) != 0 {
		return nil, fmt.Errorf("граф не сохранён: %v", issues)
	}
	saved, err := c.request(ctx, http.MethodPut, "pipelines/"+pid, p, headers)
	if err != nil {
		return nil, err
	}

	return pipelineResult(saved, pid)
}
