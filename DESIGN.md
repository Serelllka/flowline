# Design

## Source of truth

Status: Active. Date: 2026-11-25. Surfaces: Flowline graph editor, block inspector,
project library, run continuation, history. This UI iteration follows the user's
request to reduce unnecessary and unintuitive fields. Product behavior is defined
in `docs/product-spec.md`; implementation evidence in `docs/v1-verification.md`.
Reviewed: live localhost editor/AI inspector, `frontend/app.js`, `node-artifacts.js`,
`project-library.js`, `run-continuation.js`, `templates.js`, `styles.css`, existing tests.
The original light design and existing components remain the visual reference.

## Brand

Calm, compact, practical. Trust comes from actual states, versioned data and explicit
errors. Avoid decorative dashboards, large explanations, technical IDs as labels,
and controls which appear editable but do not affect execution.

## Product goals

Configure an agent by describing its task and selecting its executor. Connect blocks
and documents by their names. Inspect exact inputs/results when needed. Preserve all
advanced capabilities and existing configurations. No backend/protocol redesign in
this iteration. Success: a basic AI block exposes only name, executor and instructions
as editing fields; common document selection requires no hand-written UUID or JSON.

## Personas and jobs

Single local developer building reusable agent workflows. Primary job: configure,
run, inspect and adjust a workflow. Advanced job: customize JSON, output bindings and
check policies without changing the normal editing experience for every block.

## Information architecture

Keep existing sidebar and graph workspace. Block inspector: primary task fields,
then collapsible input, result and document sections. Display configured counts or
human-readable sources in summaries. Library: project instructions and versioned
documents. Continuation: source block/run summary, optional edits, preview, then
creation. Input/Output/Logs remain available in the results drawer.

## Design principles

- Show the task first; reveal configuration at the moment it is needed.
- Closed sections retain values and show that configuration exists.
- Invalid values expose the relevant section or a visible error indicator.
- IDs are internal references, not primary labels. Never substitute a guessed name
  or version when data is unavailable.
- Viewing, expanding or switching sections never edits the graph or saved data.
- Preserve expansion while rerendering the same block; reset for another block.
- Keep exact JSON available; no numeric conversion or automatic rewriting on view.

## Visual language

Reuse existing CSS colors, system font, pale green selection, white surfaces, fine
borders and 6–12px radii. Use 8/12/16/20px spacing. Section titles should be concise,
with quiet summaries and a disclosure affordance. Avoid new dependencies, icons or
theme layers. Reuse existing icon set. No new animation needed.

## Components

Primary field: visible label, input, inline error. Configuration section: native
`details/summary`, optional configured-count and error state. Document binding: name,
source (project library / predecessor block), remove action. Source/version selection:
native selects using readable names and version/date, retaining stable IDs as values.
Technical metadata: collapsed details. Scope CSS to these components in styles.css.

## Accessibility

Use native keyboard-operable disclosure/select/button controls, associated labels,
visible focus and meaningful remove-button names. Errors use existing alert/status
patterns and must not be communicated only by color. Preserve existing resize keyboard
controls. Target WCAG 2.2 AA usability; no formal conformance claim in this iteration.

## Responsive behavior

Desktop graph remains primary. Inspector fits existing 320–340px width; controls wrap
without horizontal scrolling. At existing narrow breakpoint inspector uses available
width. Dialog action rows wrap. No hover-only required actions.

## Interaction states

Keep actual loading/empty/access-error states. Missing linked sources remain visible
and actionable. Failed selection leaves previous saved binding intact. Stale async
responses must not switch the current project/dialog. A failed continuation preview
disables creation; editing fields invalidates an earlier preview.

## Content voice

Russian, short, concrete. Prefer «Инструкции», «Данные для блока», «Результаты»,
«Документы», «Из блока», «Из библиотеки». Keep AI/CMD, JSON and Input/Output/Logs where
they already convey a precise format. Explanations belong to optional help or errors,
not paragraphs under every field. UUID/SHA/checkpoint/fingerprint belong to details.

## Implementation constraints

Vanilla JS/CSS, existing Go backend/API unchanged. Preserve unknown/legacy values,
stable IDs, exact input JSON text, template mappings, version pins, immutable history
and continuation provenance. No implicit default changes on render. Baseline: all
119 frontend tests pass. Add behavior regressions for disclosure state and preservation,
source selection and continuation safety. Verify real browser screens on isolated QA
data; inspect user's running app without saving edits or launching paid executors.

## Verified iteration

The user confirmed block settings as the priority. Implemented the hierarchy above
in the inspector and aligned template, library-picker and continuation forms with it.
159 frontend tests pass (119 baseline); browser checks cover default fields, keyboard
disclosure, saved bindings, invalid drafts, templates and a successful CMD continuation.
Reviewed at 1280×720, 1100×820 and 390×844. Details and practical limits are recorded in
`docs/ui-iteration-verification.md`.

## Open questions

None blocking this iteration. Further navigation/history changes are separate work.
