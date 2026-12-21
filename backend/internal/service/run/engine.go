package run

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"sync"
	"time"

	"flowline/internal/cli/process"
	"flowline/internal/client/chatgpt"
	"flowline/internal/model"
	"flowline/internal/repository/git"
	"flowline/internal/repository/sqlite"
	"flowline/internal/service/composition"
	"flowline/internal/service/graph"
)

type activeRun struct {
	wake           chan struct{}
	lastSaved      model.Run
	conditionLoops []*conditionLoop
	run            model.Run
	executors      map[string]model.Executor
	cancel         context.CancelFunc
	done           chan struct{}
	loopBody       map[string]bool
	loopApproved   bool
	loopBase       string
}

type Engine struct {
	mu           sync.Mutex
	store        *sqlite.Store
	dataDir      string
	settingsPath string
	chatGPT      *chatgpt.Client
	executors    map[string]model.Executor
	configs      []model.ExecutorConfig
	provider     model.PRProvider
	registries   map[string]map[string]model.Executor
	active       map[string]*activeRun
	parallel     int
	closing      bool
}

func NewEngine(store *sqlite.Store, dataDir, settingsPath string, executors []model.Executor, provider model.PRProvider) *Engine {
	registry := make(map[string]model.Executor, len(executors))
	for _, executor := range executors {
		registry[executor.Info().ID] = executor
	}

	return &Engine{
		store: store, dataDir: dataDir, settingsPath: settingsPath,
		executors: registry, provider: provider, chatGPT: chatgpt.New(dataDir),
		registries: make(map[string]map[string]model.Executor), active: make(map[string]*activeRun), parallel: 4,
	}
}

func (e *Engine) ChatGPT() *chatgpt.Client { return e.chatGPT }

func timestamp() string { return time.Now().UTC().Format(time.RFC3339Nano) }

func (e *Engine) Runs() ([]model.Run, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	runs, err := e.store.Runs()
	if err != nil {
		return nil, err
	}
	for i, run := range runs {
		if active := e.active[run.ID]; active != nil {
			runs[i] = copyRun(active.run)
		}
	}
	return runs, nil
}

func (e *Engine) Start(ctx context.Context, pipelineID, repositoryID, branch string, prNumber int) (model.Run, error) {
	return e.StartVersion(ctx, pipelineID, repositoryID, branch, prNumber, nil)
}

func (e *Engine) StartVersion(ctx context.Context, pipelineID, repositoryID, branch string, prNumber int, expectedUpdatedAt *string) (model.Run, error) {
	p, err := e.store.Pipeline(pipelineID)
	if err != nil {
		return model.Run{}, err
	}

	if expectedUpdatedAt != nil && p.UpdatedAt != *expectedUpdatedAt {
		return model.Run{}, sqlite.ErrPipelinePrecondition
	}

	if issues := graph.ValidateGraph(p); len(issues) != 0 {
		return model.Run{}, fmt.Errorf("граф не готов к запуску: %s", strings.Join(issues, "; "))
	}

	registry, configs := e.executorSnapshot()
	for _, node := range p.Nodes {
		if node.ExecutionType() != "ai" {
			continue
		}

		if err := validateExecutor(node, registry[node.Executor]); err != nil {
			return model.Run{}, err
		}
	}

	repo, err := e.store.Repository(repositoryID)
	if err != nil {
		return model.Run{}, err
	}

	sha, err := git.ResolveBranch(ctx, repo, branch)
	if err != nil {
		return model.Run{}, err
	}

	gitContext := model.GitContext{Repository: repo, Branch: branch, SHA: sha}
	if prNumber != 0 {
		if e.provider == nil {
			return model.Run{}, errors.New("Git-провайдер ещё не настроен")
		}

		pr, err := e.provider.Validate(ctx, repo, branch, sha, prNumber)
		if err != nil {
			return model.Run{}, err
		}

		gitContext.PR = pr
	}

	for _, config := range configs {
		if config.APIKeyEnv != "" {
			process.RegisterSecret(os.Getenv(config.APIKeyEnv))
		}
	}
	projectContext, err := e.store.ProjectContext(repositoryID)
	if err != nil {
		return model.Run{}, err
	}
	targets, err := e.store.EnsureArtifactTargets(repositoryID, p)
	if err != nil {
		return model.Run{}, err
	}
	run := model.Run{FormatVersion: 2, CheckpointID: model.NewID(), ArtifactTargets: targets, ID: model.NewID(), PipelineID: p.ID, PipelineName: p.Name, Status: "running", CreatedAt: timestamp(), Snapshot: p, Context: gitContext, Nodes: make(map[string]*model.NodeRun), ExecutorConfigs: configs}
	if projectContext.ID != "" {
		run.ProjectContext = &projectContext
	}
	if err := composition.ValidatePinnedInputs(run, e.store); err != nil {
		return model.Run{}, err
	}
	loopBody, err := graph.LoopBody(p)
	if err != nil {
		return model.Run{}, err
	}

	repeats, err := graph.ConditionLoops(p)
	if err != nil {
		return model.Run{}, err
	}
	conditionLoops := make([]*conditionLoop, 0, len(repeats))
	for _, repeat := range repeats {
		conditionLoops = append(conditionLoops, &conditionLoop{RepeatLoop: repeat})
	}

	if p.Loop != nil || len(repeats) > 0 {
		run.Iteration = 1
		run.Attempts = make(map[string][]*model.NodeRun)
	}

	for _, node := range p.Nodes {
		run.Nodes[node.ID] = &model.NodeRun{AttemptID: model.NewID(), NodeID: node.ID, Status: "waiting", Inputs: map[string]string{}, Outputs: map[string]string{}}
		for _, repeat := range repeats {
			if repeat.Body[node.ID] {
				run.Nodes[node.ID].Iteration = 1
			}
		}
		if loopBody[node.ID] {
			run.Nodes[node.ID].Iteration = 1
		}
	}

	e.mu.Lock()
	defer e.mu.Unlock()
	if e.closing {
		return model.Run{}, errors.New("приложение завершает работу")
	}

	runCtx, cancel := context.WithCancel(context.Background())
	active := &activeRun{wake: make(chan struct{}, 1), run: run, executors: registry, cancel: cancel, done: make(chan struct{}), loopBody: loopBody, conditionLoops: conditionLoops}
	if err := e.store.CreateRun(run, checkpoint(active, "created")); err != nil {
		cancel()
		return model.Run{}, err
	}
	active.lastSaved = copyRun(run)
	e.registries[run.ID] = registry
	e.active[run.ID] = active
	go e.schedule(runCtx, active)

	return copyRun(run), nil
}

func copyRun(run model.Run) model.Run {
	data, _ := json.Marshal(run)
	var result model.Run
	_ = json.Unmarshal(data, &result)

	return result
}

func (e *Engine) Run(id string) (model.Run, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if active := e.active[id]; active != nil {
		return copyRun(active.run), nil
	}

	return e.store.Run(id)
}

func (e *Engine) Cancel(id string) (model.Run, error) {
	e.mu.Lock()
	active := e.active[id]
	if active != nil {
		active.cancel()
	} else {
		saved, err := e.store.Run(id)
		if err != nil {
			e.mu.Unlock()
			return model.Run{}, err
		}
		if saved.Status == "paused" {
			cp, err := e.store.Checkpoint(id, saved.CheckpointID)
			if err != nil {
				e.mu.Unlock()
				return model.Run{}, err
			}
			saved.Status, saved.FinishedAt = "cancelled", timestamp()
			for _, state := range saved.Nodes {
				if state.Status == "waiting" {
					state.Status, state.FinishedAt = "cancelled", saved.FinishedAt
				}
			}
			expected := saved.Revision
			saved.Revision++
			saved.CheckpointID = model.NewID()
			cp.ID, cp.Revision, cp.CreatedAt, cp.Reason, cp.RunStatus = saved.CheckpointID, saved.Revision, timestamp(), "cancelled", "cancelled"
			for nodeID, state := range saved.Nodes {
				cut := cp.Nodes[nodeID]
				cut.Status = state.Status
				cp.Nodes[nodeID] = cut
			}
			err = e.store.PersistTransition(saved, cp, expected, nil)
			e.mu.Unlock()
			return saved, err
		}
	}
	e.mu.Unlock()

	if active != nil {

		<-active.done
	}

	return e.Run(id)
}

func (e *Engine) Close() {
	e.mu.Lock()
	e.closing = true
	pending := make([]*activeRun, 0, len(e.active))
	for _, active := range e.active {
		active.cancel()
		pending = append(pending, active)
	}
	e.mu.Unlock()

	for _, active := range pending {
		<-active.done
	}

	e.chatGPT.Close()
}
