# UI iteration — 2026-11-25

User priority: reduce unnecessary and unintuitive block settings. Design contract:
[`DESIGN.md`](../DESIGN.md). Backend, API schema and executor behavior are unchanged.

## Implemented

- Basic AI editor shows name, executor and instructions. Bound instructions retain
  their grey source field. CMD shows name/script; Text shows name/text.
- JSON data, aliases, output names, documents and check policy are native disclosure
  sections with configured summaries. Rendering does not rewrite configuration.
- Section expansion survives rerendering the same block. Invalid settings open the
  relevant section. Invalid document JSON survives block switches and blocks save,
  launch, output renaming, context preview and template capture.
- Document bindings offer named predecessor sources and document/version selection
  from the project library. IDs remain internal values or optional metadata.
- Templates follow the same basic/advanced hierarchy. Continuation editors appear
  only after selecting an explicit change; preview remains required before creation.
- Rebinding after save prevents subsequent edits from changing an obsolete object.
  Stale picker/history/save responses cannot modify a newly selected block/dialog.

Files: `frontend/app.js`, `styles.css`, `node-artifacts.js`, `project-library.js`,
`run-continuation.js`, `templates.js`; inspector tests and dedicated UI regression
files. No new dependencies.

## Verification

- `node --test frontend/*.test.cjs`: **159/159 PASS**, baseline 119.
- `node --check` for all 10 frontend JS modules: PASS.
- `git diff --check`: PASS.
- Independent focused review: no unresolved findings after corrections; 45 focused
  tests passed in that review.

Browser checks used an isolated backend on port 4281 with disposable QA data:

1. Default AI has exactly three visible editing controls. Other settings are closed.
2. Pick a library document/version without entering an ID; save and reload the pin.
3. Pick a predecessor document by name; save its stable binding.
4. Enter invalid document JSON, switch blocks, return and attempt save: text/error
   survive, relevant sections open, saving is blocked. Repair and save succeeds.
5. Edit again after save, save and reload: the second edit is persisted.
6. Capture and save a CMD template through its simplified form.
7. Toggle continuation input editing, disable it again, preview and create: actual
   CMD continuation succeeds, retains the parent link and exact `9007199254740993`.
8. Keyboard Enter expands/collapses disclosure. Layout checked at 1280×720,
   1100×820 (320px inspector) and 390×844; fields fit and panel content scrolls.
9. No browser console errors in QA or the primary app. A source-less add-document
   button remains disabled after saving.

Local evidence: `.omx/plans/flowline-ui-evidence/browser-checks.json` and screenshots
in that directory. The primary app at `http://127.0.0.1:4173/` was inspected without
editing user data or starting runs. It remains running; the owned QA server is stopped.

## Limits

This is a frontend iteration. No fresh Go build/test run or paid AI execution was
needed; the existing backend served the integration checks. Advanced document
overrides in continuation still use an optional JSON editor. Full history/navigation
redesign and a full accessibility audit are outside this iteration.
