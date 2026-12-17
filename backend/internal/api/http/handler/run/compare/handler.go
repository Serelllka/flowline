package compare

import (
	"encoding/json"
	"errors"
	"net/http"
	"reflect"
	"sort"

	"flowline/internal/api/http/httpjson"
	"flowline/internal/api/http/response"
	"flowline/internal/model"
	"flowline/internal/service/run"
)

type change struct {
	Kind  string `json:"kind"`
	Path  string `json:"path"`
	Left  any    `json:"left"`
	Right any    `json:"right"`
}

func New(engine *run.Engine) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		leftID, rightID := r.URL.Query().Get("left"), r.URL.Query().Get("right")
		if !model.ValidID(leftID) || !model.ValidID(rightID) {
			httpjson.Error(w, http.StatusBadRequest, errors.New("нужны ID двух запусков"))
			return
		}

		left, err := engine.Run(leftID)
		if err != nil {
			httpjson.Error(w, http.StatusInternalServerError, err)
			return
		}
		right, err := engine.Run(rightID)
		if err != nil {
			httpjson.Error(w, http.StatusInternalServerError, err)
			return
		}

		httpjson.Write(w, http.StatusOK, map[string]any{"left": response.NewSummary(left), "right": response.NewSummary(right), "changes": changes(left, right)})
	}
}

func changes(left, right model.Run) []change {
	result := []change{}
	add := func(kind, path string, a, b any) {
		if !reflect.DeepEqual(a, b) {
			result = append(result, change{kind, path, a, b})
		}
	}
	add("Git", "context", left.Context, right.Context)
	add("Контекст проекта", "projectContext", left.ProjectContext, right.ProjectContext)
	add("Граф", "edges", left.Snapshot.Edges, right.Snapshot.Edges)
	add("Цикл", "loop", left.Snapshot.Loop, right.Snapshot.Loop)
	add("Исполнители", "executorConfigs", left.ExecutorConfigs, right.ExecutorConfigs)
	add("Управление", "controlOutcomes", left.ControlOutcomes, right.ControlOutcomes)
	add("Статус", "status", left.Status, right.Status)
	add("Diff", "diff", left.Diff, right.Diff)

	leftNodes, rightNodes := map[string]model.Node{}, map[string]model.Node{}
	ids := map[string]bool{}
	for _, node := range left.Snapshot.Nodes {
		leftNodes[node.ID] = node
		ids[node.ID] = true
	}
	for _, node := range right.Snapshot.Nodes {
		rightNodes[node.ID] = node
		ids[node.ID] = true
	}
	ordered := make([]string, 0, len(ids))
	for id := range ids {
		ordered = append(ordered, id)
	}
	sort.Strings(ordered)
	for _, id := range ordered {
		path := "nodes/" + id
		add("Конфигурация", path, leftNodes[id], rightNodes[id])
		a, b := left.Nodes[id], right.Nodes[id]
		if a == nil || b == nil {
			add("Результат", path, a, b)
			continue
		}
		add("Статус", path+"/status", a.Status, b.Status)
		add("Промпт", path+"/prompt", a.Prompt, b.Prompt)
		add("Input", path+"/inputJson", string(a.InputJSON), string(b.InputJSON))
		add("Артефакты", path+"/artifactVersions", a.ArtifactVersions, b.ArtifactVersions)
		add("Output", path+"/outputs", a.Outputs, b.Outputs)
		add("Diff", path+"/diff", a.Diff, b.Diff)
		add("Ошибка", path+"/error", a.Error, b.Error)
		// Render exact tokens as text so browser JSON parsing cannot round them.
		requestA, _ := json.Marshal(a.PreparedRequest)
		requestB, _ := json.Marshal(b.PreparedRequest)
		add("Запрос исполнителю", path+"/preparedRequest", string(requestA), string(requestB))
	}

	return result
}
