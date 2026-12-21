package mcp

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"flowline/internal/model"
)

type object = map[string]any

func fields(properties object, required ...string) object {
	s := object{"type": "object", "properties": properties, "additionalProperties": false}
	if len(required) > 0 {
		s["required"] = required
	}
	return s
}

func array(item object) object       { return object{"type": "array", "items": item} }
func choice(values ...string) object { return object{"type": "string", "enum": values} }
func text(description string) object {
	return object{"type": "string", "minLength": 1, "description": description}
}

var id = object{"type": "string", "pattern": "^[a-zA-Z0-9_-]{1,100}$"}
var str = object{"type": "string"}
var number = object{"type": "number"}
var version = object{"type": "string", "format": "date-time", "description": "Точный updatedAt проверенного графа, включая доли секунды."}

func bindings() object {
	return array(fields(object{"name": str, "versionId": id, "nodeId": id, "declarationId": id}, "name"))
}

func graphSchema() object {
	source := fields(object{"nodeId": id, "outputId": id}, "nodeId", "outputId")
	output := fields(object{"id": id, "name": str, "source": choice("stdout", "stderr", "exitCode"), "format": choice("json")}, "id", "name")
	document := fields(object{"id": id, "name": str, "kind": choice("text", "markdown", "json"), "outputId": id, "path": str}, "id", "name", "kind")
	node := fields(object{
		"id": id, "name": str, "type": choice("ai", "cmd", "text", "condition", "develop", "review", "test", "publish", "prompt", ""),
		"x": number, "y": number, "executor": str, "chatgptMode": choice("model", "agent"), "chatgptModel": str,
		"prompt": str, "promptSource": source, "command": str, "text": str,
		"inputJson": text(`Строка с JSON-объектом или ссылкой условия. Условие принимает {{nodeId.name}} с булевым result или {"source":"{{nodeId.stdout}}","operator":"eq","value":"OK"} для сравнения строк (eq, ne) без одного конечного LF или CRLF у источника.`),
		"inputs":    object{"type": []string{"object", "null"}, "additionalProperties": source},
		"outputs":   array(output), "artifactInputs": bindings(), "artifactOutputs": array(document),
		"checkPolicy":   fields(object{"decisionOutputId": id, "feedbackOutputId": id}, "decisionOutputId", "feedbackOutputId"),
		"maxIterations": object{"type": "integer", "minimum": 1, "maximum": 100},
	}, "id", "name", "type", "outputs")
	edge := fields(object{"from": id, "to": id, "branch": choice("yes", "no"), "loop": object{"type": "boolean"}}, "from", "to")
	loop := fields(object{
		"startNodeId": id, "endNodeId": id, "verdictOutputId": id, "feedbackOutputId": id,
		"maxIterations": object{"type": "integer", "minimum": 1, "maximum": 10},
	}, "startNodeId", "endNodeId", "verdictOutputId", "feedbackOutputId", "maxIterations")

	return fields(object{
		"id": id, "name": str, "description": str, "updatedAt": str,
		"nodes": array(node), "edges": array(edge), "loop": loop,
		"viewport": fields(object{"x": number, "y": number, "zoom": number}),
	}, "id", "name", "nodes", "edges")
}

func continuationSchema(create bool) object {
	change := fields(object{"prompt": str, "inputJson": str, "artifactInputs": bindings()})
	props := object{
		"runId": id, "checkpointId": id, "startNodeId": id,
		"overrides": fields(object{
			"projectContextRevisionId": id,
			"nodes":                    object{"type": "object", "additionalProperties": change, "description": "Правки по стабильным ID блоков."},
		}),
	}
	required := []string{"runId", "checkpointId", "startNodeId"}
	if create {
		props["previewHash"] = text("hash из успешного предпросмотра с теми же правками")
		props["requestId"] = id
		required = append(required, "previewHash", "requestId")
	}

	return fields(props, required...)
}

func arguments(raw json.RawMessage, schema object) (object, error) {
	var args object
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()
	if !json.Valid(raw) || decoder.Decode(&args) != nil || args == nil {
		return nil, errors.New("аргументы должны быть JSON-объектом")
	}

	if err := validateFields(args, schema, ""); err != nil {
		return nil, err
	}
	if args["runId"] == "compare" {
		return nil, errors.New("некорректный runId")
	}

	return args, nil
}

func validateFields(args, schema object, path string) error {
	if path != "" {
		path += "."
	}

	props, _ := schema["properties"].(object)
	additional, _ := schema["additionalProperties"].(object)
	for key, value := range args {
		spec, _ := props[key].(object)
		if spec == nil {
			spec = additional
		}
		if spec == nil {
			return fmt.Errorf("неизвестный параметр %q", path+key)
		}
		if s, ok := value.(string); path == "" && ok && strings.TrimSpace(s) == "" {
			return fmt.Errorf("некорректный параметр %s", key)
		}

		normalized, err := validateValue(value, spec, path+key)
		if err != nil {
			return err
		}
		args[key] = normalized
	}

	required, _ := schema["required"].([]string)
	for _, key := range required {
		if _, ok := args[key]; !ok {
			return fmt.Errorf("укажите %s%s", path, key)
		}
	}

	return nil
}

func validateValue(value any, spec object, path string) (any, error) {
	kind, _ := spec["type"].(string)
	if union, ok := spec["type"].([]string); ok {
		if value == nil && slices.Contains(union, "null") {
			return nil, nil
		}
		kind = union[0]
	}

	switch kind {
	case "object":
		obj, ok := value.(object)
		if !ok {
			return nil, fmt.Errorf("%s должен быть объектом", path)
		}
		return obj, validateFields(obj, spec, path)
	case "array":
		items, ok := value.([]any)
		if !ok {
			return nil, fmt.Errorf("%s должен быть массивом", path)
		}
		for i, item := range items {
			normalized, err := validateValue(item, spec["items"].(object), fmt.Sprintf("%s[%d]", path, i))
			if err != nil {
				return nil, err
			}
			items[i] = normalized
		}
	case "string":
		s, ok := value.(string)
		minLength, _ := spec["minLength"].(int)
		if !ok || utf8.RuneCountInString(s) < minLength || (spec["pattern"] != nil && !model.ValidID(s)) {
			return nil, fmt.Errorf("некорректный параметр %s", path)
		}
		if choices, ok := spec["enum"].([]string); ok && !slices.Contains(choices, s) {
			return nil, fmt.Errorf("%s должен быть одним из %s", path, strings.Join(choices, ", "))
		}
		if spec["format"] == "date-time" {
			if _, err := time.Parse(time.RFC3339Nano, s); err != nil {
				return nil, fmt.Errorf("%s должен совпадать с updatedAt из Flowline", path)
			}
		}
	case "integer":
		n, ok := value.(json.Number)
		v, err := n.Int64()
		minimum, maximum := spec["minimum"].(int), spec["maximum"].(int)
		if !ok || err != nil || v < int64(minimum) || v > int64(maximum) {
			return nil, fmt.Errorf("%s должен быть целым числом от %d до %d", path, minimum, maximum)
		}
		return int(v), nil
	case "number":
		n, ok := value.(json.Number)
		if _, err := n.Float64(); !ok || err != nil {
			return nil, fmt.Errorf("%s должен быть числом", path)
		}
	case "boolean":
		if _, ok := value.(bool); !ok {
			return nil, fmt.Errorf("%s должен быть true или false", path)
		}
	default:
		return nil, fmt.Errorf("неизвестный тип параметра %s", path)
	}

	return value, nil
}
