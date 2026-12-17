package process

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"flowline/internal/model"
)

func TestPreparedRequestRedactsWithoutChangingExecutionData(t *testing.T) {
	const secret = "flowline-test-credential-value"
	RegisterSecret(secret)
	payload := json.RawMessage(`{"value":900719925474099312345,"message":"` + secret + `"}`)
	request := model.PreparedRequest{Kind: "api", Payload: payload, Command: []string{"tool", secret}}
	var recorded model.PreparedRequest
	ctx := model.WithRequestRecorder(context.Background(), func(value model.PreparedRequest) error {
		recorded = value
		return nil
	})

	if err := RecordPreparedRequest(ctx, request); err != nil {
		t.Fatal(err)
	}
	if !recorded.Redacted || recorded.CreatedAt == "" || strings.Contains(string(recorded.Payload), secret) || recorded.Command[1] == secret {
		t.Fatalf("unsafe request snapshot: %#v", recorded)
	}
	if !strings.Contains(string(recorded.Payload), "900719925474099312345") || !json.Valid(recorded.Payload) {
		t.Fatalf("request JSON lost precision: %s", recorded.Payload)
	}
	if request.Command[1] != secret || !strings.Contains(string(payload), secret) {
		t.Fatal("snapshot redaction changed actual execution data")
	}
}

func TestPreparedRequestPreservesExactJSONWhenNoRedactionNeeded(t *testing.T) {
	const payload = "{ \"z\": 1.2300, \"a\":900719925474099312345 }"
	ctx := model.WithRequestRecorder(context.Background(), func(value model.PreparedRequest) error {
		if string(value.Payload) != payload || value.Redacted {
			t.Fatalf("clean payload changed: %s", value.Payload)
		}
		return nil
	})
	if err := RecordPreparedRequest(ctx, model.PreparedRequest{Payload: json.RawMessage(payload)}); err != nil {
		t.Fatal(err)
	}

	failure := errors.New("storage unavailable")
	ctx = model.WithRequestRecorder(context.Background(), func(model.PreparedRequest) error { return failure })
	if err := RecordPreparedRequest(ctx, model.PreparedRequest{}); !errors.Is(err, failure) {
		t.Fatalf("persistence failure swallowed: %v", err)
	}
}
