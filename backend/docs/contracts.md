# Flowline implementation contracts

Module: flowline, Go 1.27. Shared domain contracts: backend/internal/model. Implementations are split into config/app, api/http, service/run, service/graph, repository/{sqlite,git,settings,executorconfig}, client/{github,chatcompletion,chatgpt}, cli/{codex,codexagent,claude,command,process}. The service entry point is cmd/service. Executorconfig only reads the legacy format.

## HTTP package boundaries

`api/http/server.go` only wires the routes and the local-access middleware.
Each endpoint has its own package under `api/http/handler`: `bootstrap`,
`executor/{list,save}`, `chatgpt/{status,connect,disconnect,models}`, `repository/{add,context}`,
`pipeline/{get,save,validate,renameoutput}`, `run/{start,list,get,cancel}`,
`template/{list,save,delete}`, and `static`.
Each package exposes `New(...) http.HandlerFunc` and receives only the dependencies
it uses. Handlers do not import the router or each other.

`httpjson` retains strict JSON decoding, the 2 MiB request limit, error redaction
and `sql.ErrNoRows` to 404 mapping. `response` provides shared run representations,
including exact `inputJsonText`. `middleware.LocalOnly` wraps every route,
including static assets. HTTP contract tests stay beside the router and exercise
the same public paths, methods, payloads and security boundaries as the frontend.

## Block templates

`BlockTemplate` is portable configuration: id, name, type (ai/cmd/text), executor,
prompt, command, text, inputJson (JSON object text), outputs [{name, source?}], updatedAt.
Definitions do not contain node/output IDs, graph bindings (including promptSource),
edges or coordinates. Text templates retain literal text, require exactly one
output and normalize irrelevant execution fields away and inputJson to `{}`.
`NormalizeBlockTemplate` validates the execution fields, JSON syntax and output
definitions, without resolving graph references or checking profile availability.
The original JSON text is retained; type-irrelevant fields are cleared.

`GET /api/templates`, `PUT /api/templates/{id}`, `DELETE /api/templates/{id}`
provide the library; bootstrap includes `templates`. Missing inputJson defaults
to `{}`; explicit null or invalid object text is rejected. The server assigns
updatedAt. Lists are arrays, including an empty library; missing deletes return
404. All existing loopback/origin/mutation-header restrictions apply.

Migration `004_block_templates.sql` adds the SQLite table. Storage lives in
`repository/sqlite/templates.go`. Template edits/deletes never update pipelines
or runs. The frontend creates independent block instances with fresh node/output
IDs and empty graph bindings, then saves them through the ordinary pipeline API.
Frontend: buildless HTML/CSS/JS in frontend, served same-origin by backend.

JSON uses camelCase. IDs UUID/random hex, output names identifiers.

Types (exported Go field names follow normal acronyms):
- Repository: ID, Name, Path, Remote (all string).
- Branch: Name, SHA (string).
- PullRequest: Number(int), Title, URL, Head, Base, HeadSHA, BaseSHA, Repository (string).
- GitContext: Repository(Repository), Branch, SHA (string), PR(*PullRequest).
- Output: ID, Name, Source (string); optional source is stdout/stderr/exitCode for CMD only, inferred from the standard name if omitted.
- Source: NodeID, OutputID (string).
- Node: ID, Type, Name, Executor, Prompt, Command, Text (string); PromptSource(*Source, optional `promptSource`); InputJSON(*string, JSON field `inputJson`, optional text); X,Y(float64); Outputs([]Output); Inputs(map[string]Source).
- Edge: From, To(string).
- Viewport: X,Y,Zoom(float64).
- Pipeline: ID, Name, Description(string), Nodes([]Node), Edges([]Edge), Viewport(Viewport), UpdatedAt(string).
- NodeRun: NodeID, Status, StartedAt, FinishedAt, Error, Prompt, Command, Stdout, Stderr, Logs, Worktree, Commit, Diff(string); InputJSON(json.RawMessage, resolved envelope); Inputs(map[string]string); Outputs(map[string]string); ExitCode(*int).
- Run: ID, PipelineID, PipelineName, Status, CreatedAt, FinishedAt, Error, Diff(string); Snapshot(Pipeline); Context(GitContext); Nodes(map[string]*NodeRun).
States: waiting,running,success,error,cancelled,skipped,interrupted. Run terminal success/error/cancelled/interrupted.
- ExecutorInfo (API only): id,name,available,detail,kind (optional),agentAvailable.

Graph API:
ValidateGraph(Pipeline) []string. Empty nodes invalid for run; SavePipeline may store incomplete draft.
ResolveInputs(Pipeline, Node, GitContext, map[string]*NodeRun) (map[string]string,error).
RenderPrompt(prompt string, inputs map[string]string) (string,error).
ResolveInputJSON(Pipeline, Node, GitContext, map[string]*NodeRun, map[string]string) (json.RawMessage,error).
RenameOutput(*Pipeline,nodeID,outputID,newName string) error. Bindings use stable output IDs; rewrite shorthand/qualified AI prompt and JSON string-value tokens only when reference resolves to renamed output. Preserve aliases, JSON keys, CMD source identity and literal scripts; qualify collisions atomically.
Only direct consumers need reference rewrites. Incomplete JSON in unrelated draft nodes does not block a rename; invalid JSON in an affected consumer still rejects it atomically.
Builtin tokens: context,repository,branch,commit,pull_request. Direct predecessors only. Qualified token: nodeID.outputName. Implicit shorthand is ambiguous if two direct predecessors expose same name, unless explicit Node.Inputs alias resolves it. Validate missing sources, outputs, direct edges, duplicate IDs/edges, cycles, invalid names, reserved aliases, malformed tokens. ValidateGraph requires a nonempty Executor for AI and a nonempty inline Prompt unless PromptSource is connected; actual profile availability belongs to engine. CMD requires a nonempty Command and valid stream sources. Unknown types fail in draft and execution validation.
ResolveInputs provides builtins, unambiguous predecessor outputs, qualified output names, explicit aliases. Outputs map keyed by output NAME; bindings by output ID mapped via snapshot.

SQLite repository API:
OpenStore(path string)(*Store,error), Close() error.
Repositories()([]Repository,error), SaveRepository(Repository) error, Repository(id)(Repository,error).
Pipelines()([]Pipeline,error), SavePipeline(Pipeline) error, Pipeline(id)(Pipeline,error).
Runs()([]Run,error), Run(id)(Run,error), SaveRun(Run) error.
RecoverRuns() error: mark previously running/waiting runs interrupted and active nodes interrupted, waiting nodes skipped. Preserve history/snapshots; SaveRun must reject changing existing snapshot/context. Use embedded SQL migrations, WAL, busy timeout. sql.ErrNoRows on missing.

HTTP JSON API:
GET /api/bootstrap -> {repositories:[],pipelines:[],runs:[],executors:[],publication:{enabled:true,detail:"local preparation only"}}
POST /api/repositories {path} -> Repository
GET /api/repositories/:id/context -> {branches:[],pullRequests:[],prError:"..."} (branches can succeed even if PR access fails)
GET /api/pipelines/:id -> Pipeline with ETag
PUT /api/pipelines/:id Pipeline -> Pipeline with ETag (draft allowed)
POST /api/pipelines/:id/validate Pipeline -> {errors:[]}
POST /api/pipelines/:id/rename-output {pipeline,nodeId,outputId,name} -> Pipeline
POST /api/runs {pipelineId,repositoryId,branch,prNumber?,expectedUpdatedAt?} -> Run (validates saved pipeline and actual context)
GET /api/runs -> []Run
GET /api/runs/:id -> Run
POST /api/runs/:id/cancel -> Run
Errors HTTP >=400: {error:string,details?:[]}. UI polls active run every 800ms; no mock timers/results.
CSRF: frontend sends X-Flowline-Request: 1 on all mutations; backend validates Origin/Host loopback same-origin.

UI starts empty (templates allowed as unsaved graphs, never fake histories/repositories/results). Run snapshot shown separately with return-to-editor button; historical graph is immutable, node inputs/output/logs visible. Current editing doesn't affect Run.Snapshot.

### Pipeline versions

Bootstrap advertises `pipelinePreconditions: true`. The MCP client requests
`?pipelineView=summary&runView=summary` to omit graph bodies, templates,
executor diagnostics and full run details from the overview.

The ETag is the quoted server-assigned `updatedAt`. Use `If-None-Match: *`
to create a pipeline or `If-Match: "<updatedAt>"` to replace a known version.
The store checks the precondition and writes the new version in one transaction.
Omitting both headers preserves unconditional saves for existing UI clients.
Run creation can require `expectedUpdatedAt` on the graph used for the snapshot.
Failed preconditions return HTTP 412. A graph version does not pin the branch
head. The run records the resolved commit in `context.sha`.

## Executor configuration

GET /api/executors -> {configs:[],executors:[]}; POST /api/executors {configs:[]} saves nonsecret definitions atomically. Config fields: id,name,kind,command,model,baseUrl,apiKeyEnv. Supported kinds are codex, claude, chatgpt and openai-compatible. APIKeyEnv names a backend environment variable. Keys are never returned. A run includes immutable executorConfigs and retains executor instances selected at creation.

### ChatGPT OAuth

The `chatgpt` profile accepts only `id`, `name` and `kind`. AI nodes and templates
store `chatgptMode` (`model` or `agent`) and `chatgptModel` (catalog slug).
These fields travel with the graph and its immutable snapshots. The engine shares
one connection per data directory. When the account is connected and there is no
explicit ChatGPT profile, the engine adds ChatGPT to the available `executors`
and to run snapshots. This leaves the editable `configs` and settings file intact.
Registration identifiers persist in
`chatgpt-registration.json`. Credentials live in the macOS Keychain.

| Route | Request and response |
| --- | --- |
| `POST /api/chatgpt/connect` | Send `{}` to start PKCE. The response contains `url` for the login tab. A separate, temporary 127.0.0.1 listener receives the callback. |
| `GET /api/chatgpt/status` | Returns `signedIn`, `connected`, `pending`, `email`, `error` and `agentAvailable`. Only `connected` indicates the plan permission was granted. |
| `GET /api/chatgpt/models` | Returns `{models:[{id,name}]}` from the account catalog in provider order. |
| `POST /api/chatgpt/disconnect` | Send `{}` to cancel pending login or sign out and stop active requests. Returns status including a warning if remote revocation was unconfirmed. |

Model calls require a completed Responses stream. Agent calls use a temporary
Codex app-server process and a workspace-write sandbox. Both enforce the output
schema. A subscription cap pauses scheduling and records a
`chatgpt_usage_limit` control outcome for the affected attempt. The user can
create a linked continuation. Commands are never replayed automatically on a 401.

### Local settings

Application settings are read from `~/.flowline/settings.json` (or `--settings`).
SQLite, run worktrees and the instance lock default to the same global
`~/.flowline` directory, regardless of cwd or an alternate settings file location.
Explicit `dataDir`/`--data` may select another directory. Project-local state is
not automatically merged into this database.
The document contains optional `listen`, `dataDir`, `frontendDir` and `executors`.
Explicit CLI flags override server/path settings. File-relative paths resolve from
the settings directory; CLI-relative paths resolve from cwd; `~/` is supported.
POST /api/executors updates only `executors` in that document and preserves server
settings. Startup reads without rewriting. If the implicit default file is absent,
legacy `<data>/executors.json` is read; malformed settings never fall back silently.

Publication means only local preparation (description, checks summary, release notes and diff). Flowline has no push, remote PR mutation, merge or release endpoint.

## Bounded feedback loop

`Pipeline.loop` is optional: `{startNodeId, endNodeId, verdictOutputId,
feedbackOutputId, maxIterations}`. One loop, 1–10 attempts. IDs are stable and the
two end outputs must differ. Ordinary edges remain a DAG. The repeated body is
the intersection of start descendants and end ancestors, including both endpoints
(AI/CMD). A path must connect them; no body edge may leave except through the end.
Draft validation checks shape; execution validation also checks topology/references.

The scheduler inspects the end verdict before scheduling its consumers: trimmed
`OK` releases them; `REWORK` with nonempty feedback archives/resets only body nodes.
All other verdicts, exhausted attempts and executor errors fail explicitly. Text
and external dependencies are not repeated. The next start prepends the previous
end commit to its Git parents; repeated nodes use unique attempt worktree paths.

`loop_iteration` and `loop_feedback` are reserved input tokens. ResolveInputs defaults
them to `"1"`/`""`; execution overrides them for body nodes before resolving JSON
and prompts. `Run.iteration` and `Run.loopFeedback` persist current state.
`NodeRun.iteration` identifies a body attempt. `Run.nodes` holds current states;
`Run.attempts[nodeId]` holds archived previous states with their full inputs,
outputs, logs, commits and diffs. HTTP wraps archived states with `inputJsonText`
just like current states to preserve exact JSON numbers. Restart interrupts current
states without discarding earlier attempts. Loop configuration belongs to the
immutable snapshot; JSON persistence requires no schema migration.

Optional `model.CheckExecutor.ExecuteCheck` is invoked only on the configured end
AI node. The chat-completion adapter may report unresolved failed checks as a valid
`REWORK` with nonempty feedback, appending factual tool diagnostics to that feedback.
It still rejects `OK` with failed checks, malformed results, authentication and
transport errors. Ordinary `Execute` retains its failed-check enforcement.

The frontend offers explicit installation of reusable developer/tester templates
and creation of a Text task → developer → tester starter. Existing presets are not
overwritten; each instantiated block/output receives new IDs. A blank Text task is
a valid draft, and model instructions forbid inventing a task. Installation does
not start executors. Loop configuration, feedback rendering and attempt browsing
are separate from the saved role definitions.

## Conditions and branch edges

A string comparison uses an `inputJson` string containing
`{"source":"{{nodeId.stdout}}","operator":"eq","value":"OK"}`.
`eq` and `ne` compare case-sensitive strings after removing one trailing LF
or CRLF from the resolved source. The expected value is literal. History retains
the original source, the operator, the expected value and the boolean result.
The boolean input forms below remain supported.

AI nodes and templates may declare `format: "json"` on individual outputs.
The executor returns a string containing a JSON object or array. Invalid output
fails the block. The string format for downstream consumers stays unchanged.

`Node.type = "condition"` has exactly two fixed output names, `yes` and `no`,
with ordinary stable output IDs. It has no executor or comparison expression.
Its `inputJson` accepts an object with a strictly boolean `result`, or a whole
reference `{{nodeId.outputName}}` (optionally JSON-quoted) to such an object.
`{"result":"{{nodeId.outputName}}"}` accepts a reference to a JSON boolean only.
Literal strings, numbers, null and missing result are errors. References are
resolved once against successful direct predecessors. The resolved object is
stored in `NodeRun.inputJson` and exposed through `inputJsonText` in history.

Edges from conditions require `branch: "yes" | "no"`; ordinary edges have no
branch field. `NodeRun.branch` records the decision. Both named outputs contain
boolean strings, and only the chosen branch is activated. Deliberately unselected
nodes use `status: "skipped", skipReason: "branch"`, which does not fail the run.
Explicit conditional inputs gate a destination even when ordinary data inputs
succeed. Joins wait for terminal predecessors and use successful active paths;
referencing a skipped result fails explicitly when rendering the consumer input.

`loop: true` on a condition edge requests a repeat back to an ancestor in the DAG
formed by non-loop edges. Repeat edges do not supply ordinary dependency inputs.
`Node.maxIterations` on the controller bounds attempts to 1–100 (UI default 3).
Each condition has at most one repeat edge. Loop bodies are nonoverlapping, have
a path from start to controller, and may exit only through their controller.
The repeating branch cannot also have forward edges. Pending repeat transitions
prevent the run from finishing, including loops without an exit consumer whose
last inactive ancestors become skipped during the final scheduler pass.
Explicit repeat edges cannot be mixed with the legacy `Pipeline.loop` setting.

The scheduler waits for the body to settle before archiving and resetting it.
The previous controller commit becomes the next start's Git parent; each attempt
uses a distinct worktree. `loop_iteration` and `loop_feedback` provide the attempt
number and previous controller inputs as JSON. Existing `Run.attempts` preserves
full prior states and decisions. Reaching the cap is an error, cancellation stops
repetition, and editing a draft never alters a run snapshot. Condition templates
are not supported in the current template library.

## Execution types and JSON input

`ai`, `cmd`, `text` and `condition` are execution types. `develop`, `review`, `test`, `publish`, `prompt`
and the empty type remain AI-compatible. New templates create AI nodes with stage
names. No storage migration or historical payload rewrite is required.

New AI/CMD nodes default inputJson to the text `{}`. The backend also uses `{}` when the
field is absent on ai/cmd. Explicit empty/invalid/non-object JSON is a run validation
error; incomplete JSON drafts can still save. On legacy nodes, absent inputJson
preserves exact prompt-only execution; setting the field opts into the new envelope.

Text nodes return `Node.Text` literally through exactly one output, with no model
or shell executor and no JSON-input parsing. Empty text is valid. Text nodes are
sources: they have no input port, and draft/run validation rejects incoming edges.
They retain the normal worktree preparation/snapshot path for Git isolation.
Their exitCode is absent because no executor process runs.

AI nodes may bind `promptSource: {nodeId, outputId}` to one existing output of a
direct predecessor. The ordinary `{from,to}` edge remains the scheduling dependency;
the UI renders that edge to the bottom prompt port. The binding uses stable output
IDs, permits any string-producing block, and survives output renames. Missing
sources/outputs/dependency edges or bindings on non-AI nodes fail graph validation.
`ResolvePrompt` uses the successful predecessor result literally, never templates
it a second time. Empty/whitespace bound output is a runtime error before invoking
the AI executor. While bound, the inline Prompt is inactive, including its token
validation. Without a binding, existing inline prompt behavior is unchanged. JSON
envelopes remain independent. Text and bindings are saved in pipeline/run JSON;
no schema migration or old-snapshot rewrite is needed.

Envelope fields: `context` (GitContext), `predecessors` (node ID -> output name ->
string), `inputs` (existing resolved builtin/shorthand/qualified/alias bindings),
`data` (resolved user JSON object). References are substituted once in JSON string
values recursively, preserving JSON escaping and numeric precision. Keys remain
literal. Reference validation uses existing direct-edge and stable-ID rules.

AI appends the serialized envelope to the rendered instructions and keeps the
existing named-output protocol. CMD runs literal Command using `/bin/bash
--noprofile --norc -e -o pipefail -c`, receives the envelope plus a newline on stdin,
and needs no profile. Commands use the same isolated worktree, process guardian,
30-minute timeout, cancellation, dependency failure and Git snapshot paths.

CMD creation in the palette supplies three stable output definitions: stdout,
stderr, exitCode. Each can map to any of those sources via Source; empty stdout and
stderr are valid results. Renaming an inferred standard source makes Source explicit.
AI rejects Source fields. CMD output values are strings, including exitCode;
NodeRun.ExitCode remains numeric. On error, both streams, outputs, code, logs,
resolved input and script remain available. RunProcessStreams returns bounded raw
stdout/stderr separately; RunProcess retains the existing stdout/code/error API.
Callbacks redact complete lines, and execution redacts streams and JSON structurally
before persistence. Stored source configuration remains the immutable user snapshot.

HTTP run responses (including bootstrap, list, start and cancel) also expose
`nodes[id].inputJsonText` when resolved input exists. This is the exact stored,
already-redacted JSON as a string so history can display numbers beyond JavaScript
precision without rounding or converting them to null. The existing `inputJson`
object stays unchanged for API consumers; `inputJsonText` is derived at the HTTP
boundary and is not duplicated in storage.
