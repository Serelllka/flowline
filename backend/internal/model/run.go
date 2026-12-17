package model

import "encoding/json"

type NodeRun struct {
	AttemptID         string              `json:"attemptId,omitempty"`
	InputCommit       string              `json:"inputCommit,omitempty"`
	InputCheckpointID string              `json:"inputCheckpointId,omitempty"`
	InputFingerprint  string              `json:"inputFingerprint,omitempty"`
	ArtifactVersions  []ArtifactReference `json:"artifactVersions,omitempty"`
	InheritedFrom     *AttemptReference   `json:"inheritedFrom,omitempty"`
	PreparedRequest   *PreparedRequest    `json:"preparedRequest,omitempty"`
	PreparedRequests  []PreparedRequest   `json:"preparedRequests,omitempty"`
	Branch            string              `json:"branch,omitempty"`
	SkipReason        string              `json:"skipReason,omitempty"`
	Iteration         int                 `json:"iteration,omitempty"`
	NodeID            string              `json:"nodeId"`
	Status            string              `json:"status"`
	StartedAt         string              `json:"startedAt"`
	FinishedAt        string              `json:"finishedAt"`
	Error             string              `json:"error"`
	Prompt            string              `json:"prompt"`
	Command           string              `json:"command,omitempty"`
	InputJSON         json.RawMessage     `json:"inputJson,omitempty"`
	Stdout            string              `json:"stdout,omitempty"`
	Stderr            string              `json:"stderr,omitempty"`
	Logs              string              `json:"logs"`
	Worktree          string              `json:"worktree"`
	Commit            string              `json:"commit"`
	Diff              string              `json:"diff"`
	Inputs            map[string]string   `json:"inputs"`
	Outputs           map[string]string   `json:"outputs"`
	ExitCode          *int                `json:"exitCode"`
}

type Run struct {
	ContinuationPreviewHash string                  `json:"continuationPreviewHash,omitempty"`
	FormatVersion           int                     `json:"formatVersion,omitempty"`
	Revision                int64                   `json:"revision,omitempty"`
	CheckpointID            string                  `json:"checkpointId,omitempty"`
	ProjectContext          *ProjectContextRevision `json:"projectContext,omitempty"`
	ArtifactTargets         map[string]string       `json:"artifactTargets,omitempty"`
	ParentRunID             string                  `json:"parentRunId,omitempty"`
	OriginCheckpointID      string                  `json:"originCheckpointId,omitempty"`
	ContinuationRequestID   string                  `json:"continuationRequestId,omitempty"`
	ContinuationOverrides   *ContinuationOverrides  `json:"continuationOverrides,omitempty"`
	ControlOutcomes         []ControlOutcome        `json:"controlOutcomes,omitempty"`
	Iteration               int                     `json:"iteration,omitempty"`
	LoopFeedback            string                  `json:"loopFeedback,omitempty"`
	Attempts                map[string][]*NodeRun   `json:"attempts,omitempty"`
	ExecutorConfigs         []ExecutorConfig        `json:"executorConfigs"`
	ID                      string                  `json:"id"`
	PipelineID              string                  `json:"pipelineId"`
	PipelineName            string                  `json:"pipelineName"`
	Status                  string                  `json:"status"`
	CreatedAt               string                  `json:"createdAt"`
	FinishedAt              string                  `json:"finishedAt"`
	Error                   string                  `json:"error"`
	Diff                    string                  `json:"diff"`
	Snapshot                Pipeline                `json:"snapshot"`
	Context                 GitContext              `json:"context"`
	Nodes                   map[string]*NodeRun     `json:"nodes"`
}
