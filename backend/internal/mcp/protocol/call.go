package protocol

import (
	"context"
	"encoding/json"
	"slices"
)

func (s *server) start(ctx context.Context, id any, params fields, modern bool) {
	var name string
	if json.Unmarshal(params["name"], &name) != nil || name == "" {
		s.fail(id, -32602, "Expected tool name")
		return
	}

	index := slices.IndexFunc(s.tools, func(t Tool) bool { return t.Name == name })
	if index < 0 {
		s.fail(id, -32602, "Unknown tool. Check tools/list and the enabled permissions.")
		return
	}

	args := params["arguments"]
	if args == nil {
		args = json.RawMessage("{}")
	}
	if len(args) == 0 || args[0] != '{' {
		s.fail(id, -32602, "Tool arguments must be an object")
		return
	}

	if len(s.pending) >= 16 {
		s.fail(id, -32603, "Too many concurrent tool calls")
		return
	}

	ctx, cancel := context.WithCancel(ctx)
	s.pending[id] = cancel
	s.workers.Go(func() {
		defer cancel()

		value, err := s.tools[index].Call(ctx, args)
		result := toolResult(value, err)

		s.mu.Lock()
		defer s.mu.Unlock()

		delete(s.pending, id)
		if ctx.Err() == nil {
			s.reply(id, result, modern)
		}
	})
}

func toolResult(value any, err error) object {
	if err != nil {
		return object{"isError": true, "content": []object{{"type": "text", "text": err.Error()}}}
	}

	data, err := json.Marshal(value)
	if err != nil {
		return object{"isError": true, "content": []object{{"type": "text", "text": "Cannot encode Flowline response"}}}
	}

	switch data[0] {
	case '{':
	case '[':
		data = append(append([]byte(`{"items":`), data...), '}')
	default:
		data = append(append([]byte(`{"value":`), data...), '}')
	}

	return object{"isError": false, "content": []object{{"type": "text", "text": string(data)}}, "structuredContent": json.RawMessage(data)}
}
