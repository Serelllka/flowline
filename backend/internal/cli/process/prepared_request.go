package process

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"time"

	"flowline/internal/model"
)

// RecordPreparedRequest applies the same secret boundary as logs before giving
// the engine a request snapshot. Adapters retain their original execution data.
func RecordPreparedRequest(ctx context.Context, request model.PreparedRequest) error {
	request.CreatedAt = time.Now().UTC().Format(time.RFC3339Nano)
	redact := func(value string) string {
		safe := Redact(value)
		request.Redacted = request.Redacted || safe != value
		return safe
	}
	request.Stdin = redact(request.Stdin)
	request.Model = redact(request.Model)
	command := make([]string, len(request.Command))
	for i, value := range request.Command {
		command[i] = redact(value)
	}
	request.Command = command

	for _, field := range []*json.RawMessage{&request.Payload, &request.OutputSchema} {
		if len(*field) == 0 {
			continue
		}

		decoder := json.NewDecoder(bytes.NewReader(*field))
		decoder.UseNumber()
		var original any
		if err := decoder.Decode(&original); err != nil {
			return fmt.Errorf("некорректный снимок запроса: %w", err)
		}
		canonical, err := json.Marshal(original)
		if err != nil {
			return err
		}
		safe, err := RedactJSON(*field)
		if err != nil {
			return err
		}
		if !bytes.Equal(safe, canonical) {
			request.Redacted = true
			*field = safe
		}
	}

	if err := model.RecordRequest(ctx, request); err != nil {
		return fmt.Errorf("не удалось сохранить запрос исполнителя: %w", err)
	}

	return nil
}
