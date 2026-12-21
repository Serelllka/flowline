package mcp

import (
	"context"
	"errors"
)

const nodeFields = "nodeId status startedAt finishedAt error attemptId inputCheckpointId inputCommit commit exitCode iteration branch skipReason inheritedFrom artifactVersions"

func runSummary(data any) object {
	run := pick(data, "id pipelineId pipelineName status createdAt finishedAt revision parentRunId originCheckpointId")
	git := pick(asObject(data)["context"], "branch sha pr")
	git["repository"] = pick(asObject(asObject(data)["context"])["repository"], "id name path")
	run["context"] = git

	return run
}

func (c *client) runs(ctx context.Context, args object) (any, error) {
	data, err := c.get(ctx, "runs?view=summary")
	if err != nil {
		return nil, err
	}

	limit, ok := args["limit"].(int)
	if !ok {
		limit = 20
	}
	list, ok := data.([]any)
	if !ok {
		return nil, errors.New("Flowline не вернул список запусков")
	}
	result := make([]object, 0, limit)
	for _, item := range list {
		run := runSummary(item)
		if pid := args["pipelineId"]; pid != nil && run["pipelineId"] != pid {
			continue
		}
		git := asObject(run["context"])
		if rid := args["repositoryId"]; rid != nil && asObject(git["repository"])["id"] != rid {
			continue
		}
		result = append(result, run)
		if len(result) == limit {
			break
		}
	}

	return object{"runs": result}, nil
}

func runStatus(data any, err error) (any, error) {
	if err != nil {
		return nil, err
	}

	raw := asObject(data)
	if raw["id"] == nil || raw["status"] == nil {
		return nil, errors.New("ответ Flowline не содержит статуса запуска")
	}
	result := runSummary(raw)
	for _, k := range []string{"error", "iteration", "checkpointId", "controlOutcomes"} {
		if v, ok := raw[k]; ok {
			result[k] = v
		}
	}
	nodes := object{}
	for key, n := range asObject(raw["nodes"]) {
		nodes[key] = pick(n, nodeFields)
	}
	snapshot := asObject(raw["snapshot"])
	result["pipelineUpdatedAt"] = snapshot["updatedAt"]
	definitions, _ := snapshot["nodes"].([]any)
	for _, n := range definitions {
		def := asObject(n)
		key, _ := def["id"].(string)
		if state := asObject(nodes[key]); state != nil {
			state["name"], state["type"] = def["name"], def["type"]
		}
	}
	attempts := object{}
	for key, items := range asObject(raw["attempts"]) {
		attempts[key] = project(items, nodeFields)
	}
	result["nodes"], result["attempts"] = nodes, attempts

	return result, nil
}

func (c *client) run(ctx context.Context, args object) (object, error) {
	key := args["runId"].(string)
	data, err := c.get(ctx, "runs/"+key)
	if err != nil {
		return nil, err
	}
	if asObject(data)["id"] != key {
		return nil, errors.New("Flowline не вернул запрошенный запуск")
	}

	return asObject(data), nil
}

func (c *client) status(ctx context.Context, args object) (any, error) {
	raw, err := c.run(ctx, args)
	value, err := runStatus(raw, err)
	if err != nil {
		return nil, err
	}
	if args["includeSnapshot"] == true {
		details := pick(raw, "snapshot continuationOverrides")
		result := asObject(value)
		for k, v := range details {
			result[k] = v
		}
		if maskedConfig(details) {
			result["redacted"] = true
		}
	}

	return value, nil
}

func (c *client) node(ctx context.Context, args object) (any, error) {
	run, err := c.run(ctx, args)
	if err != nil {
		return nil, err
	}
	nodeID := args["nodeId"].(string)
	node := asObject(asObject(run["nodes"])[nodeID])
	if node == nil {
		return nil, errors.New("блок не найден в этом запуске")
	}
	if attempt, ok := args["attemptId"].(string); ok && node["attemptId"] != attempt {
		items, _ := asObject(run["attempts"])[nodeID].([]any)
		node = nil
		for _, entry := range items {
			if asObject(entry)["attemptId"] == attempt {
				node = asObject(entry)
				break
			}
		}
		if node == nil {
			return nil, errors.New("попытка не найдена у указанного блока")
		}
	}

	fields := map[string]string{
		"input":  "inputJson inputJsonText inputs prompt command",
		"output": "outputs artifactVersions exitCode",
		"logs":   "logs stdout stderr exitCode",
		"diff":   "diff inputCommit commit",
	}
	section := args["section"].(string)
	result := pick(node, "nodeId status attemptId error inheritedFrom "+fields[section])
	result["runId"], result["section"] = args["runId"], section
	return result, nil
}

func (c *client) diff(ctx context.Context, args object) (any, error) {
	run, err := c.run(ctx, args)
	if err != nil {
		return nil, err
	}
	return pick(run, "id status diff"), nil
}

func (c *client) start(ctx context.Context, args object) (any, error) {
	if err := c.checkVersion(ctx, args["pipelineId"].(string), args["expectedUpdatedAt"].(string)); err != nil {
		return nil, err
	}

	return runStatus(c.post(ctx, "runs", args))
}

func (c *client) pause(ctx context.Context, args object) (any, error) {
	return runStatus(c.post(ctx, "runs/"+args["runId"].(string)+"/pause", object{}))
}

func (c *client) cancel(ctx context.Context, args object) (any, error) {
	return runStatus(c.post(ctx, "runs/"+args["runId"].(string)+"/cancel", object{}))
}

func (c *client) previewContinuation(ctx context.Context, args object) (any, error) {
	data, err := c.post(ctx, "runs/"+args["runId"].(string)+"/continuation-preview", pick(args, "checkpointId startNodeId overrides"))
	if err != nil {
		return nil, err
	}
	result := pick(data, "parentRunId checkpointId startNodeId hash reusedNodeIds rerunNodeIds errors")
	issues, ok := result["errors"].([]any)
	hash, _ := result["hash"].(string)
	if !ok || (len(issues) == 0 && hash == "") || result["parentRunId"] != args["runId"] || result["checkpointId"] != args["checkpointId"] || result["startNodeId"] != args["startNodeId"] {
		return nil, errors.New("Flowline не вернул план запрошенного продолжения")
	}

	return result, nil
}

func (c *client) resume(ctx context.Context, args object) (any, error) {
	parent, err := c.run(ctx, args)
	if err != nil {
		return nil, err
	}
	if parent["snapshot"] == nil {
		return nil, errors.New("исходный снимок запуска недоступен")
	}
	if maskedConfig(pick(parent, "snapshot continuationOverrides")) {
		return nil, errMasked
	}

	body := pick(args, "checkpointId startNodeId overrides previewHash requestId")
	return runStatus(c.post(ctx, "runs/"+args["runId"].(string)+"/continue", body))
}
