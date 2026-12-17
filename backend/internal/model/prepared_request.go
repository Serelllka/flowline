package model

import (
	"context"
	"encoding/json"
)

// PreparedRequest is the observable request assembled by Flowline, without
// credentials. It does not describe hidden requests inside a provider or CLI.
type PreparedRequest struct {
	Kind         string          `json:"kind"`
	Sequence     int             `json:"sequence"`
	Model        string          `json:"model,omitempty"`
	Command      []string        `json:"command,omitempty"`
	Stdin        string          `json:"stdin,omitempty"`
	Payload      json.RawMessage `json:"payload,omitempty"`
	OutputSchema json.RawMessage `json:"outputSchema,omitempty"`
	CreatedAt    string          `json:"createdAt"`
	Redacted     bool            `json:"redacted,omitempty"`
}

type requestRecorderKey struct{}

// WithRequestRecorder installs a request-scoped persistence hook. An error from
// the hook must stop the adapter before it starts the process or sends a request.
func WithRequestRecorder(ctx context.Context, record func(PreparedRequest) error) context.Context {
	return context.WithValue(ctx, requestRecorderKey{}, record)
}

func RecordRequest(ctx context.Context, request PreparedRequest) error {
	if err := ctx.Err(); err != nil {
		return err
	}

	if record, ok := ctx.Value(requestRecorderKey{}).(func(PreparedRequest) error); ok && record != nil {
		return record(request)
	}

	return nil
}

// PolicyCheckExecutor supports explicitly configured checking roles independently
// of whether the graph uses a condition or a legacy review loop.
type PolicyCheckExecutor interface {
	ExecutePolicyCheck(context.Context, Node, string, string, CheckPolicy, func(string)) (map[string]string, int, error)
}

type CheckResult struct {
	Started     bool   `json:"started"`
	Completed   bool   `json:"completed"`
	ExitCode    int    `json:"exitCode"`
	FailureKind string `json:"failureKind,omitempty"`
	Diagnostics string `json:"diagnostics,omitempty"`
}
