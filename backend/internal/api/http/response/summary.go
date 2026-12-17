package response

import "flowline/internal/model"

// Summary contains only metadata; details are fetched when opening a run.
type Summary struct {
	ID                 string           `json:"id"`
	PipelineID         string           `json:"pipelineId"`
	PipelineName       string           `json:"pipelineName"`
	Status             string           `json:"status"`
	CreatedAt          string           `json:"createdAt"`
	FinishedAt         string           `json:"finishedAt"`
	Revision           int64            `json:"revision"`
	ParentRunID        string           `json:"parentRunId,omitempty"`
	OriginCheckpointID string           `json:"originCheckpointId,omitempty"`
	Context            model.GitContext `json:"context"`
}

func NewSummary(run model.Run) Summary {
	return Summary{ID: run.ID, PipelineID: run.PipelineID, PipelineName: run.PipelineName, Status: run.Status, CreatedAt: run.CreatedAt, FinishedAt: run.FinishedAt, Revision: run.Revision, ParentRunID: run.ParentRunID, OriginCheckpointID: run.OriginCheckpointID, Context: run.Context}
}

func Summaries(runs []model.Run) []Summary {
	result := make([]Summary, len(runs))
	for i, run := range runs {
		result[i] = NewSummary(run)
	}

	return result
}
