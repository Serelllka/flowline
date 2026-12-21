package mcp

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
)

func asObject(value any) object {
	m, _ := value.(object)
	return m
}

func pick(value any, keys string) object {
	src := asObject(value)
	dst := object{}
	for _, key := range strings.Fields(keys) {
		if v, ok := src[key]; ok {
			dst[key] = v
		}
	}

	return dst
}

func project(value any, keys string) []object {
	items, _ := value.([]any)
	result := make([]object, 0, len(items))
	for _, item := range items {
		result = append(result, pick(item, keys))
	}

	return result
}

func catalogError(field string) error {
	return fmt.Errorf("неожиданный формат ответа Flowline (%s). Проверьте --url и версию сервиса", field)
}

func catalogList(value any, required ...string) bool {
	rows, ok := value.([]any)
	if !ok {
		return false
	}

	for _, row := range rows {
		item := asObject(row)
		if item == nil {
			return false
		}
		for _, key := range required {
			if v, _ := item[key].(string); strings.TrimSpace(v) == "" {
				return false
			}
		}
	}

	return true
}

func catalogNumber(value any) int64 {
	n, _ := value.(json.Number)
	i, err := n.Int64()
	if err != nil {
		return -1
	}

	return i
}

func (c *client) bootstrap(ctx context.Context) (object, error) {
	data, err := c.get(ctx, "bootstrap?runView=summary&pipelineView=summary")
	if err != nil {
		return nil, err
	}
	body := asObject(data)
	if !catalogList(body["repositories"], "name") || !catalogList(body["pipelines"], "id") {
		return nil, catalogError("bootstrap")
	}
	if _, present := body["executors"]; (present || body["pipelinePreconditions"] == true) && !catalogList(body["executors"], "id") {
		return nil, catalogError("bootstrap.executors")
	}

	return body, nil
}

func (c *client) overview(ctx context.Context, _ object) (any, error) {
	data, err := c.bootstrap(ctx)
	if err != nil {
		return nil, err
	}

	if _, ok := data["executors"]; !ok {
		return nil, catalogError("bootstrap.executors")
	}

	return object{
		"permissions":  c.permissions,
		"repositories": project(data["repositories"], "id name path"),
		"executors":    project(data["executors"], "id name kind model available agentAvailable"),
		"pipelines":    project(data["pipelines"], "id name description updatedAt"),
	}, nil
}

func (c *client) repositoryContext(ctx context.Context, args object) (any, error) {
	data, err := c.get(ctx, "repositories/"+args["repositoryId"].(string)+"/context")
	if err != nil {
		return nil, err
	}

	body := asObject(data)
	prs, present := body["pullRequests"]
	if !present || !catalogList(body["branches"], "name", "sha") {
		return nil, catalogError("branches, pullRequests")
	}
	if prs == nil {
		prs = []any{}
	}
	if !catalogList(prs, "head", "base") {
		return nil, catalogError("pullRequests")
	}
	for _, pr := range prs.([]any) {
		if catalogNumber(asObject(pr)["number"]) < 1 {
			return nil, catalogError("pullRequests.number")
		}
	}
	if _, ok := body["prError"].(string); !ok {
		return nil, catalogError("prError")
	}

	return object{
		"branches":     project(body["branches"], "name sha"),
		"pullRequests": project(prs, "number title url head base headSha baseSha repository"),
		"prError":      body["prError"],
	}, nil
}

func (c *client) models(ctx context.Context, _ object) (any, error) {
	data, err := c.get(ctx, "chatgpt/models")
	if err != nil {
		return nil, err
	}
	models := asObject(data)["models"]
	if !catalogList(models, "id") {
		return nil, catalogError("models")
	}

	return object{"models": project(models, "id name")}, nil
}

func (c *client) templates(ctx context.Context, _ object) (any, error) {
	data, err := c.get(ctx, "templates")
	if err != nil {
		return nil, err
	}

	if !catalogList(data, "id", "name", "type") {
		return nil, catalogError("templates")
	}
	for _, row := range data.([]any) {
		if !catalogList(asObject(row)["outputs"], "name") {
			return nil, catalogError("templates.outputs")
		}
	}

	return object{"templates": project(data, "id name type executor chatgptMode chatgptModel prompt command text inputJson outputs artifactOutputs checkPolicy updatedAt")}, nil
}

func (c *client) projectContext(ctx context.Context, args object) (any, error) {
	data, err := c.get(ctx, "repositories/"+args["repositoryId"].(string)+"/project-context")
	if err != nil {
		return nil, err
	}

	body := asObject(data)
	revision := catalogNumber(body["revision"])
	id, _ := body["id"].(string)
	_, instructions := body["instructions"].(string)
	bindings, present := body["artifacts"]
	if body["repositoryId"] != args["repositoryId"] || revision < 0 || (revision > 0 && id == "") || !instructions || !present {
		return nil, catalogError("project-context")
	}
	if bindings == nil {
		bindings = []any{}
	}
	if !catalogList(bindings, "name", "versionId") {
		return nil, catalogError("project-context.artifacts")
	}

	result := pick(body, "id repositoryId revision instructions createdAt")
	result["artifacts"] = project(bindings, "name versionId")

	return result, nil
}

func (c *client) artifacts(ctx context.Context, args object) (any, error) {
	data, err := c.get(ctx, "repositories/"+args["repositoryId"].(string)+"/artifacts")
	if err != nil {
		return nil, err
	}

	if !catalogList(data, "id", "name", "kind", "headVersionId") {
		return nil, catalogError("artifacts")
	}
	for _, row := range data.([]any) {
		if asObject(row)["repositoryId"] != args["repositoryId"] {
			return nil, catalogError("artifacts.repositoryId")
		}
	}

	return object{"artifacts": project(data, "id repositoryId name kind headVersionId createdAt")}, nil
}

const versionFields = "id artifactId repositoryId version sha256 byteLength createdAt origin"

func (c *client) versions(ctx context.Context, args object) (any, error) {
	data, err := c.get(ctx, "artifacts/"+args["artifactId"].(string)+"/versions")
	if err != nil {
		return nil, err
	}

	if !catalogList(data, "id") {
		return nil, catalogError("versions")
	}
	for _, row := range data.([]any) {
		v := asObject(row)
		if v["artifactId"] != args["artifactId"] || catalogNumber(v["version"]) < 1 {
			return nil, catalogError("versions")
		}
	}

	return object{"versions": project(data, versionFields)}, nil
}

func (c *client) artifact(ctx context.Context, args object) (any, error) {
	data, err := c.get(ctx, "artifacts/"+args["artifactId"].(string)+"/versions/"+args["versionId"].(string))
	if err != nil {
		return nil, err
	}
	v := pick(data, versionFields+" content")
	if v["id"] != args["versionId"] || v["artifactId"] != args["artifactId"] {
		return nil, errors.New("Flowline не вернул запрошенную версию документа")
	}
	size := catalogNumber(v["byteLength"])
	if _, ok := v["content"]; !ok && size == 0 {
		v["content"] = ""
	}
	content, ok := v["content"].(string)
	if !ok || catalogNumber(v["version"]) < 1 || int64(len(content)) != size {
		return nil, catalogError("version.content")
	}

	return v, nil
}
