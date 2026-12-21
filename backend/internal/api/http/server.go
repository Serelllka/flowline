package httpapi

import (
	"net/http"

	artifactcreate "flowline/internal/api/http/handler/artifact/create"
	artifactcreateversion "flowline/internal/api/http/handler/artifact/createversion"
	artifactgetversion "flowline/internal/api/http/handler/artifact/getversion"
	artifactlist "flowline/internal/api/http/handler/artifact/list"
	artifactversions "flowline/internal/api/http/handler/artifact/versions"
	"flowline/internal/api/http/handler/bootstrap"
	chatgptconnect "flowline/internal/api/http/handler/chatgpt/connect"
	chatgptdisconnect "flowline/internal/api/http/handler/chatgpt/disconnect"
	chatgptmodels "flowline/internal/api/http/handler/chatgpt/models"
	chatgptstatus "flowline/internal/api/http/handler/chatgpt/status"
	executorlist "flowline/internal/api/http/handler/executor/list"
	executorsave "flowline/internal/api/http/handler/executor/save"
	pipelineget "flowline/internal/api/http/handler/pipeline/get"
	pipelinepreviewcontext "flowline/internal/api/http/handler/pipeline/previewcontext"
	pipelinerenameoutput "flowline/internal/api/http/handler/pipeline/renameoutput"
	pipelinesave "flowline/internal/api/http/handler/pipeline/save"
	pipelinevalidate "flowline/internal/api/http/handler/pipeline/validate"
	projectcontextget "flowline/internal/api/http/handler/projectcontext/get"
	projectcontextsave "flowline/internal/api/http/handler/projectcontext/save"
	repositoryadd "flowline/internal/api/http/handler/repository/add"
	repositorycontext "flowline/internal/api/http/handler/repository/context"
	runcancel "flowline/internal/api/http/handler/run/cancel"
	runcompare "flowline/internal/api/http/handler/run/compare"
	runget "flowline/internal/api/http/handler/run/get"
	runlist "flowline/internal/api/http/handler/run/list"
	runpause "flowline/internal/api/http/handler/run/pause"
	runpreview "flowline/internal/api/http/handler/run/preview"
	runresume "flowline/internal/api/http/handler/run/resume"
	runstart "flowline/internal/api/http/handler/run/start"
	"flowline/internal/api/http/handler/static"
	templatedelete "flowline/internal/api/http/handler/template/delete"
	templatelist "flowline/internal/api/http/handler/template/list"
	templatesave "flowline/internal/api/http/handler/template/save"
	"flowline/internal/api/http/middleware"
	"flowline/internal/model"
	"flowline/internal/repository/sqlite"
	"flowline/internal/service/run"
)

func NewServer(store *sqlite.Store, engine *run.Engine, provider model.PRProvider, frontend string) http.Handler {
	mux := http.NewServeMux()
	mux.Handle("GET /api/bootstrap", bootstrap.New(store, engine))
	mux.Handle("GET /api/chatgpt/status", chatgptstatus.New(engine.ChatGPT()))
	mux.Handle("POST /api/chatgpt/connect", chatgptconnect.New(engine.ChatGPT()))
	mux.Handle("POST /api/chatgpt/disconnect", chatgptdisconnect.New(engine.ChatGPT()))
	mux.Handle("GET /api/chatgpt/models", chatgptmodels.New(engine.ChatGPT()))
	mux.Handle("GET /api/executors", executorlist.New(engine))
	mux.Handle("POST /api/executors", executorsave.New(engine))
	mux.Handle("GET /api/templates", templatelist.New(store))
	mux.Handle("PUT /api/templates/{id}", templatesave.New(store))
	mux.Handle("DELETE /api/templates/{id}", templatedelete.New(store))
	mux.Handle("POST /api/repositories", repositoryadd.New(store))
	mux.Handle("GET /api/repositories/{id}/context", repositorycontext.New(store, provider))
	mux.Handle("GET /api/repositories/{id}/project-context", projectcontextget.New(store))
	mux.Handle("PUT /api/repositories/{id}/project-context", projectcontextsave.New(store))
	mux.Handle("GET /api/repositories/{id}/artifacts", artifactlist.New(store))
	mux.Handle("POST /api/repositories/{id}/artifacts", artifactcreate.New(store))
	mux.Handle("GET /api/artifacts/{id}/versions", artifactversions.New(store))
	mux.Handle("POST /api/artifacts/{id}/versions", artifactcreateversion.New(store))
	mux.Handle("GET /api/artifacts/{id}/versions/{versionId}", artifactgetversion.New(store))
	mux.Handle("GET /api/pipelines/{id}", pipelineget.New(store))
	mux.Handle("PUT /api/pipelines/{id}", pipelinesave.New(store))
	mux.Handle("POST /api/pipelines/{id}/validate", pipelinevalidate.New(engine))
	mux.Handle("POST /api/pipelines/{id}/preview-context", pipelinepreviewcontext.New(store))
	mux.Handle("POST /api/pipelines/{id}/rename-output", pipelinerenameoutput.New())
	mux.Handle("POST /api/runs", runstart.New(engine))
	mux.Handle("GET /api/runs", runlist.New(engine))
	mux.Handle("GET /api/runs/compare", runcompare.New(engine))
	mux.Handle("GET /api/runs/{id}", runget.New(engine))
	mux.Handle("POST /api/runs/{id}/cancel", runcancel.New(engine))
	mux.Handle("POST /api/runs/{id}/pause", runpause.New(engine))
	mux.Handle("POST /api/runs/{id}/continuation-preview", runpreview.New(engine))
	mux.Handle("POST /api/runs/{id}/continue", runresume.New(engine))
	mux.Handle("/", static.New(frontend))

	return middleware.LocalOnly(mux)
}
