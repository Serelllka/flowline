package composition

import (
	"encoding/json"
	"testing"

	"flowline/internal/model"
)

type versions map[string]model.ArtifactVersion

func (v versions) ArtifactVersionByID(id string) (model.ArtifactVersion, error) { return v[id], nil }
func TestCompositionPinsVersionsAndPreservesNumbers(t *testing.T) {
	input := `{"large":9007199254740993}`
	node := model.Node{ID: "consumer", Type: "ai", InputJSON: &input, ArtifactInputs: []model.ArtifactBinding{{Name: "spec", NodeID: "producer", DeclarationID: "document"}}}
	run := model.Run{Context: model.GitContext{Repository: model.Repository{ID: "project"}}, Snapshot: model.Pipeline{Nodes: []model.Node{node}, Edges: []model.Edge{{From: "producer", To: "consumer"}}}, Nodes: map[string]*model.NodeRun{"producer": {Status: "success", Outputs: map[string]string{}, ArtifactVersions: []model.ArtifactReference{{DeclarationID: "document", VersionID: "v1"}}}}, ProjectContext: &model.ProjectContextRevision{ID: "context1", Instructions: "instructions"}}
	payload, err := Resolve(run, node, map[string]string{}, versions{"v1": {ID: "v1", ArtifactID: "document", RepositoryID: "project", Content: "version one", SHA256: "hash"}})
	if err != nil {
		t.Fatal(err)
	}
	var envelope map[string]json.RawMessage
	if err := json.Unmarshal(payload, &envelope); err != nil {
		t.Fatal(err)
	}
	var data map[string]json.RawMessage
	_ = json.Unmarshal(envelope["data"], &data)
	if string(data["large"]) != "9007199254740993" {
		t.Fatal("numeric token changed", string(payload))
	}
	var artifacts map[string]ArtifactInput
	_ = json.Unmarshal(envelope["artifacts"], &artifacts)
	if artifacts["spec"].VersionID != "v1" || artifacts["spec"].Content != "version one" {
		t.Fatal("wrong artifact", artifacts)
	}
	run.Nodes["producer"].Status = "running"
	if _, err := Resolve(run, node, map[string]string{}, versions{}); err == nil {
		t.Fatal("accepted unfinished producer")
	}
}
