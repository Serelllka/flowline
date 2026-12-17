package model

type CheckPolicy struct {
	DecisionOutputID string `json:"decisionOutputId"`
	FeedbackOutputID string `json:"feedbackOutputId"`
}

type AttemptReference struct {
	RunID     string `json:"runId"`
	NodeID    string `json:"nodeId"`
	AttemptID string `json:"attemptId"`
}

type ControlOutcome struct {
	NodeID    string `json:"nodeId,omitempty"`
	AttemptID string `json:"attemptId,omitempty"`
	Kind      string `json:"kind"`
	Message   string `json:"message"`
	CreatedAt string `json:"createdAt"`
}

type CheckpointNode struct {
	AttemptID   string `json:"attemptId,omitempty"`
	Status      string `json:"status"`
	Iteration   int    `json:"iteration,omitempty"`
	Branch      string `json:"branch,omitempty"`
	SkipReason  string `json:"skipReason,omitempty"`
	InputCommit string `json:"inputCommit,omitempty"`
	Commit      string `json:"commit,omitempty"`
}

type ConditionLoopState struct {
	Base     string `json:"base"`
	Feedback string `json:"feedback"`
}

type SchedulerState struct {
	LegacyBase     string                        `json:"legacyBase,omitempty"`
	LegacyApproved bool                          `json:"legacyApproved,omitempty"`
	ConditionLoops map[string]ConditionLoopState `json:"conditionLoops,omitempty"`
}

type RunCheckpoint struct {
	ID              string                    `json:"id"`
	RunID           string                    `json:"runId"`
	Revision        int64                     `json:"revision"`
	CreatedAt       string                    `json:"createdAt"`
	Reason          string                    `json:"reason"`
	RunStatus       string                    `json:"runStatus"`
	Nodes           map[string]CheckpointNode `json:"nodes"`
	LoopState       SchedulerState            `json:"loopState"`
	Iteration       int                       `json:"iteration,omitempty"`
	LoopFeedback    string                    `json:"loopFeedback,omitempty"`
	ControlOutcomes []ControlOutcome          `json:"controlOutcomes,omitempty"`
}

type NodeOverride struct {
	Prompt         *string            `json:"prompt,omitempty"`
	InputJSON      *string            `json:"inputJson,omitempty"`
	ArtifactInputs *[]ArtifactBinding `json:"artifactInputs,omitempty"`
}

type ContinuationOverrides struct {
	Nodes                    map[string]NodeOverride `json:"nodes,omitempty"`
	ProjectContextRevisionID string                  `json:"projectContextRevisionId,omitempty"`
}

type ContinuationRequest struct {
	CheckpointID string                `json:"checkpointId"`
	StartNodeID  string                `json:"startNodeId"`
	Overrides    ContinuationOverrides `json:"overrides"`
	PreviewHash  string                `json:"previewHash,omitempty"`
	RequestID    string                `json:"requestId,omitempty"`
}

type ContinuationPreview struct {
	ParentRunID   string   `json:"parentRunId"`
	CheckpointID  string   `json:"checkpointId"`
	StartNodeID   string   `json:"startNodeId"`
	Hash          string   `json:"hash"`
	ReusedNodeIDs []string `json:"reusedNodeIds"`
	RerunNodeIDs  []string `json:"rerunNodeIds"`
	Errors        []string `json:"errors"`
}

func TerminalNodeStatus(status string) bool {
	switch status {
	case "success", "error", "cancelled", "skipped", "interrupted":
		return true
	default:
		return false
	}
}
