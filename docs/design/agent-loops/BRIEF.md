# Agent loops from chat — shared brief (2026-09-21)

Goal (verbatim from the user): "start agent loops from the chat. Ideally the chat box can
turn into a terminal shell like the computer lab in aws-agent-core project and i can have
visibility into context and model. and then run things like `/meeting /agenda create a meeting
with X team and create a ppt based on the X meeting and the active board work. 200k` and then
what happens is a pipeline gets generated with the correct nodes and it iteratively creates an
agent-core microvm computer lab session that builds the pipeline and executes it continuously
with a context of 200k".

Four repos, one contract. Every agent codes against THIS file. Do not invent other shapes.
No fixture data in shipped code; honest states ("planner unavailable", "no devbox runtime").

## 1. Command grammar (frontend parses, platform re-parses and is authoritative)

```
/agent <instruction …> [--model haiku|sonnet|opus] [<N>k]
```
- Leading `/word` tokens inside the instruction are *step hints* (`/meeting /agenda create …`
  → hints `['meeting','agenda']`, instruction = the rest). Hints are advisory to the planner.
- A trailing token matching `/^(\d+)k$/i` is `contextBudgetTokens = N * 1000`
  (default 200_000, clamp 20_000..1_000_000). A trailing `--model x` picks the model
  (default `sonnet`). Anything else stays in the instruction text (max 4000 chars).
- Parsed shape (`AgentLoopRequest`):
  ```ts
  { instruction: string; hints: string[]; contextBudgetTokens: number;
    model: 'haiku'|'sonnet'|'opus'|string; chatChannel: string;
    requestedBy: string; requestedByName?: string; references?: { documentId?: string; workGraph?: { personId: string; nodeId?: string } } }
  ```

## 2. Platform: `/agent` builtin chat command (platform-api)

- `registerChatCommandPipeline({ trigger: '/agent', pipelineId: 'chat-agent-loop', label: 'Start an agent loop', hint: 'in a cloud computer · budgeted', requires: { argumentText: true } })`
  in `src/chat/builtinChatCommands.ts`. Extra fields arrive in `input.extra`:
  `{ contextBudgetTokens?, model?, hints? }` (client-parsed); the server re-parses
  `argumentText` and the server result wins.
- `prepare`: run the **planner** (toolless agent call, model haiku, existing `AgentClient`,
  30s cap) with a strict JSON contract:
  ```ts
  type LoopPlan = { steps: LoopStep[] }
  type LoopStep = { id: string; title: string; kind: 'meeting'|'agenda'|'research'|'document'|'deck'|'code'|'review'|'other';
                    prompt: string; dependsOn: string[]; done: string /* acceptance sentence */ }
  ```
  1..6 steps, ids `s1..s6`, `dependsOn` must reference earlier ids. Validate; if the planner
  fails or returns garbage, fall back to ONE step `{ id:'s1', kind:'other', title: instruction.slice(0,80), prompt: instruction, dependsOn: [] }`
  and set `plan.source = 'fallback'` (surfaced, never hidden).
- `buildDefinition`: generated pipeline `chat-agent-loop:<runId-ish>`:
  trigger(platform) → one `agent` node per step (chained by `dependsOn`; independent
  steps fork/join). Node data:
  ```ts
  { type:'agent', prompt: step.prompt + '\n\nAcceptance: ' + step.done, model, runtime:'devbox',
    contextBudgetTokens, maxTurns: 40, timeoutMs: 20*60_000, allowedTools: ['Read','Write','Edit','Bash','Glob','Grep'],
    label: step.title, loop: { kind: step.kind, stepId: step.id } }
  ```
  Node ids = `agent:<stepId>`; node titles = `step.title` (these ARE the "correct nodes"
  the user sees in the pipelines editor and in the Active Now graph).
- `triggerPayload`: `{ instruction, hints, contextBudgetTokens, model, plan, chatChannel, requestedBy, requestedByName }`.
- `card`: `{ kind:'agent-run', agent: { userId:'agent:loop', displayName:'Agent loop' },
  lab: { model, contextBudgetTokens, planSource: 'planner'|'fallback', steps: [{ id, title, kind }] } }`.
  `postCard: true` — the card is the visible anchor in the conversation.

### `AgentNodeData` additions (`src/pipeline/agent/types.ts`)
```ts
runtime?: 'local' | 'devbox';         // default 'local' = existing ClaudeCodeAgentClient
contextBudgetTokens?: number;         // devbox only; loop stops with stopReason 'budget'
label?: string; loop?: { kind: string; stepId: string };
```
`AgentStopReason` gains `'budget'`. `AgentStepOutput` gains
`{ iterations: number; contextTokens: number; contextBudgetTokens?: number; runtime: 'local'|'devbox'; sessionId?: string; boxId?: string }`.

### `DevboxAgentClient implements AgentClient` (`src/pipeline/agent/DevboxAgentClient.ts`)
- Base URL `AGENTCORE_DEVBOX_URL` (default = `WORK_GRAPH_COMPUTE_SOURCE_URL`, i.e.
  `http://host.docker.internal:14030` under Tilt). Calls the **internal** HMAC router
  (section 3) signed exactly like the existing work-graph compute-capabilities envelope
  (`WORK_GRAPH_SERVICE_AUTH_SECRET`, ttl 30s) — reuse the signer already in platform-api.
- One devbox session per pipeline **run** (shared workspace across steps): first devbox
  step creates it (`POST /internal/devbox/sessions` → `{ sessionId, boxId }`) and stores it
  in run context `context.lab = { sessionId, boxId }`; later steps reuse it. On
  `pipeline:run:completed|failed|cancelled` platform calls `DELETE /internal/devbox/:sessionId`.
- Continuous execution = the loop:
  ```
  iteration 1: POST /:sessionId/task { prompt, model, resume: (iteration>1 || context.lab existed) }
  parse SSE (stream-json re-framed): assistant text, tool_use/tool_result → AgentToolCall,
  result.usage → contextTokens = input_tokens + cache_read_input_tokens + cache_creation_input_tokens (last turn)
  stop when: result text's last line is `DONE` (case-insensitive, alone on a line) → 'complete'
             contextTokens >= contextBudgetTokens → 'budget'
             iterations >= maxTurns → 'max_turns' ; wall clock → 'timeout' ; SSE error → 'error'
  otherwise iteration n+1 prompt: "Continue the same task. When the acceptance is met, reply with the deliverable summary and the single word DONE on the last line."
  ```
  Emit `pipeline:step:agent:tool` as today plus `pipeline:step:agent:iteration`
  `{ runId, stepId, iteration, contextTokens, contextBudgetTokens, model }` (LooseEmit, same
  bridge as tool events).

### Routes (`src/routes/agentLoops.ts`, mounted `/api/agent-loops`)
- `GET /:runId` → `{ runId, pipelineId, status, model, contextBudgetTokens, contextTokens, iterations,
  lab: { sessionId?, boxId?, runtime }, steps: [{ id, nodeId, title, kind, status, iterations, contextTokens, tokensIn, tokensOut, stopReason? }], plan: { source, steps } }`
  (requester or a viewer of the chat channel).
- `GET /:runId/tail` → SSE proxy of middleware `GET /internal/devbox/boxes/:boxId/tail`
  (replay + live). Frames pass through unchanged: `{ type: 'task_started'|'assistant'|'tool_use'|'tool_result'|'result'|'devbox_error'|'status', … , ts }`.
- `POST /:runId/instruct { text }` → `POST /:sessionId/task { prompt: text, resume: true }` fire-and-forget
  (202) ONLY while the run is waiting/idle between iterations or finished; 409 while a step is mid-task.
- `POST /:runId/shell-url` → proxy of `/:sessionId/shell-url` (requester only) → `{ url, expiresAt }`.
- `POST /:runId/stop` → cancels the pipeline run (existing cancel path) and stops the session.

## 3. Middleware (aws-agentcore `middleware/`): internal HMAC devbox router

Mount `/internal/devbox` BEFORE `sessionMiddleware()` like `/internal/work-graph/compute-capabilities`,
same `verifyEnvelope` (`WORK_GRAPH_SERVICE_AUTH_SECRET`/`SERVICE_AUTH_SECRET`, ttl 30s).
Body carries `{ principal: { service: 'platform-api', requestedBy: <userId> } }` on writes.
Routes (same handlers/semantics as `/api/devbox`, service principal instead of a browser session):
- `GET  /status` · `POST /sessions { requestedBy, label?, projectId? }` → `{ sessionId, boxId }`
  (registers the box with `ownerId = requestedBy`, `label`)
- `POST /:sessionId/task` (SSE) · `GET /boxes/:boxId/tail` (SSE) · `POST /:sessionId/shell-url`
  `{ requestedBy }` · `DELETE /:sessionId`.
- `MOCK_AGENTCORE=true` (Tilt) must make the whole loop work offline: `/task` streams a
  plausible stream-json sequence (`assistant` text, one `tool_use`+`tool_result`, then
  `result` with `usage: { input_tokens, output_tokens, cache_read_input_tokens, cache_creation_input_tokens }`),
  honours `resume` (the mock's cumulative context grows per resumed task so `budget`
  is reachable), and its result text ends with `DONE` on the 3rd resumed iteration.
  Never label mock output as real: include `mock: true` on frames.

## 4. ui-components: the chat box becomes the lab (`social/ChatLabShell.tsx`, root export)

> **Corrected 2026-09-28** (`LAB-PANE-PLAN.md`): the lab no longer replaces the message list +
> composer — with a call docked it hid the call shelf too. It opens as the `lab` side pane
> (`ChatLabShell variant="pane"`) beside a conversation that stays; the loop's card streams in the thread.

`ChatLabShell` replaces the message list + composer inside the chat column while a loop is
open. Composed from `PaneStatusLine`/`shortModelName`, `DotMeter`, `LogStream`, `ShellTerminal`
(lazy, only when `shell` is provided), `Badge`, `Button`, `Tabs`. Tailwind tokens only.
```ts
export type LabStatus = 'planning'|'starting'|'running'|'waiting'|'done'|'failed'|'stopped'|'budget';
export interface LabStep { id: string; title: string; kind: string; status: 'pending'|'running'|'done'|'failed'|'skipped'; iterations?: number; contextTokens?: number }
export interface LabEvent { id: string; at: string; kind: 'command'|'text'|'tool'|'result'|'error'|'status'|'iteration'; text: string; detail?: string; mock?: boolean }
export interface ChatLabShellProps {
  title: string;                       // the instruction, truncated
  status: LabStatus; model: string; contextBudgetTokens: number; contextTokens: number; iterations: number;
  planSource?: 'planner'|'fallback';
  steps: LabStep[]; events: LabEvent[];
  onInstruct?: (text: string) => void | Promise<void>;   // the `›` prompt line; disabled while status==='running'
  onStop?: () => void; onBackToChat: () => void; onOpenRun?: () => void; onOpenGraph?: () => void;
  shell?: { sessionId: string; shellUrl?: string; onRequestShell?: () => void };  // ShellTerminal tab when present
  notice?: string;                     // honest states: "Planner unavailable · single step", "Mock runtime"
  className?: string; 'data-testid'?: string;
}
```
Layout (top → bottom): status line (dot + status label · model chip · `contextTokens/contextBudgetTokens`
as "42k / 200k" with DotMeter · iterations · Stop · Back to chat), step rail (horizontal chips
with status dots; running step pulses), tabs `Stream | Terminal` (Terminal only when `shell`),
LogStream body (monospace, autoscroll, tool events collapsed with detail), footer prompt line
`› Continue with…` + Send. Keyboard: Escape = back to chat; Enter sends the instruction.
Tests: render states, budget meter maths (k formatting), prompt disabled while running,
Escape → onBackToChat. Also export a `formatTokens(n)` helper (`200000 → '200k'`).

Also export `ChatLabPill` (small inline pill "Agent loop · running · 42k/200k" with Open) for the
composer's chip row so a running loop stays reachable after "Back to chat".

## 5. Host (realtime-examples `frontend/`) — after the Active Now host agent lands

> **Corrected 2026-09-28** (`LAB-PANE-PLAN.md`): `?lab=<runId>` and the column swap are retired —
> the outcome opens `?panel=lab:<runId>` (an old `?lab=` link is rewritten to it), the loop's
> `AgentRunCard` shows the live phase with "Open lab", and the pill shows while the pane is closed.
- `frontend/src/chat/commands/agentCommand.ts` (`/agent`, parses section 1, dispatches to
  `POST /api/chat/commands/agent/run` with `extra`), registered in `buildAppChatCommands`.
- Outcome `{ kind:'run', runId, lab:true }` → MessagesPage stores `lab=<runId>` in the URL for
  that conversation and renders `ChatLabShell` in the chat column, fed by
  `GET /api/agent-loops/:runId` (poll 2s while not terminal) + `EventSource(/api/agent-loops/:runId/tail)`;
  `onInstruct` → `/instruct`; `onStop` → `/stop`; shell tab → `/shell-url`.
- "Back to chat" keeps the loop alive and shows `ChatLabPill` above the composer.
- The Active Now graph (already streaming pipeline runs as run nodes) shows the generated
  nodes; clicking the run node's "Open run" opens the lab.
- Playwright live check: type the example command as frank, expect the shell, the model chip,
  the budget meter reaching a value, the step rail with ≥1 step, and a run node in the graph.

## 6. Ports / env
frontend 15174 · platform-api 13001 · gateway 18080 · middleware 14030 (`MOCK_AGENTCORE=true`
under Tilt) · Tilt 11350. Env: `AGENTCORE_DEVBOX_URL`, `WORK_GRAPH_SERVICE_AUTH_SECRET`
(already set for platform-api and middleware in the Tiltfile — confirm, add to docker-compose /
k8s manifests where the compute-source URL already appears).

## 7. Compute-session detail pane (Codex visual, 2026-09-21 20:24) — real data only

Target capture: `scratchpad/target/codex-compute-pane.png`. The pane opens when a work-graph node
whose provenance is an agent-loop run (node id = runId, kind 'run'/'agent'/'terminal') is selected,
and for a Computer Lab session. Layout top → bottom (existing `WorkNodePane` chrome, `banner` slot
replaced by the header card for this kind):
- Header: drag handle · session label (e.g. `auth-migration-3` = `lab.boxId`/label) · breadcrumb
  `AgentCore microVM › <project>` · status pill (RUNNING/QUEUED/DONE/FAILED/BUDGET) · close.
- Owner row: avatar + display name · "Shared with you" / "Yours".
- Actions: `>_ Open shell` (primary, only when the viewer may open a shell) · `Reference in chat` · `…`.
- Task card: icon · title (step or instruction) · description · status pill · `Started 09:15 · 30m elapsed`.
- Metrics grid (4): Model `claude-sonnet-5` · Cost `$0.0400` · Context `32% (128K)` (= contextTokens/contextBudgetTokens) · Environment `devbox:task`.
- Tabs: Overview | Terminal | Files | Activity.
  - Overview: "Live terminal preview" (dark block, last ≤8 tail lines, `$ <label>` first, ▶/✓/○ glyphs
    by frame type, blinking cursor while running) + "Open in new"; "Progress · N steps" list
    (step title · Completed · 2m 14s / Running · 30m elapsed / Queued); two cards: "Artifacts · N files"
    (name, size, updated, download) and "Work item" (key, status pill, title, tags, ↗).
  - Terminal: the real `ShellTerminal` (lazy) after "Open shell"; before that, the preview + button.
  - Files: artifact list (full) with download via an authorized platform route.
  - Activity: the tail events as a LogStream (same mapping as ChatLabShell).
Data (host builds it; additive on `WorkActivityNodeDetail`):
```ts
compute?: {
  label: string; runtime: 'agentcore-microvm'|'local'; project?: string; status: LabStatus;
  owner: { id: string; name: string; avatarUrl?: string }; shared: boolean;
  task: { title: string; description?: string; startedAt?: string; elapsedMs?: number; environment: string };
  metrics: { model: string; costUsd?: number; contextTokens: number; contextBudgetTokens?: number };
  terminalPreview: { lines: { glyph: 'prompt'|'step'|'done'|'pending'|'text'; text: string }[]; running: boolean };
  progress: LabStep[];  // from the plan
  artifacts: { id: string; name: string; sizeBytes?: number; updatedAt?: string; onDownload?: () => void }[];
  workItem?: { key: string; status: string; title: string; tags: string[]; onOpen?: () => void };
  events: LabEvent[];
  onOpenShell?: () => void; onOpenInNew?: () => void;
}
```
Backend for it: `GET /api/agent-loops/:runId` gains `label`, `project?`, `startedAt`, `elapsedMs`,
`costUsd` (from the run's cost rows), `environment` ('devbox:task'), `artifacts[]` (from middleware
`GET /internal/devbox/:sessionId/files`), `workItem?` (a `task` node the run references, if any);
`GET /api/agent-loops/:runId/files/:fileId` streams a file (requester or channel viewer);
`GET /api/agent-loops?person=<id>&day&timezone` lists a person's loops for the Computer Lab tab.
Middleware: `GET /internal/devbox/:sessionId/files` → `{ files: [{ id, name, sizeBytes, updatedAt }] }`,
`GET /internal/devbox/:sessionId/files/:fileId` → bytes. In mock mode the loop writes a real
`notes.md` under a per-session temp dir with the mock output (no invented report names).

Activity header gains a view switch `Activity | Computer Lab` (`view`, `onViewChange` on
`WorkActivityHeader`); Computer Lab renders the existing `ComputerLab` composite (compute subpath)
for the person's loops (host maps `GET /api/agent-loops?person=` into its `computers`).

## 8. Composer modes (Codex visual, 2026-09-21 20:25) — additive on `RichChatComposer`

Target capture: `scratchpad/target/codex-composer-modes.png`. Above the editor, below the
reference row:
- Process status line: dot + `Presentation agent · v3 generating · Terminal tests running`
  (`processes: { id, label, tone: 'running'|'idle'|'failed'|'done' }[]`; hidden when empty).
- Segmented control `Chat | Agent | Terminal` (`mode`, `onModeChange`, icons: chat bubble, cog, `>_`),
  with the reference chip row on the same line at the right when there is room.
- Editor placeholder per mode: chat "Message <name>, ask an agent, or run a command…", agent
  "Tell the agent what to do… (budget and model in the status line)", terminal "$ command in the
  cloud shell".
- Hints row under the editor: `/` for commands · `>_` for shell · `⌘K` to quickly open
  (`hints?: { key: string; label: string }[]`, defaults to those three; `⌘K` calls `onQuickOpen`).
- Toolbar: attach · integrations (host-provided `toolbarExtras`) · Send with a split dropdown
  (`sendOptions?: { id, label }[]`, `onSendOption`) — e.g. "Send", "Send as agent task", "Run in shell".
- Terminal mode: the editor becomes a single-line monospace prompt; Enter calls `onCommand`-like
  `onShellCommand(text)`; history with ↑/↓ (in-memory).
- Agent mode: Enter composes `/agent <text>` through the existing command path (`onSend` receives
  `{ text: '/agent …', mode: 'agent' }`), so the host's `/agent` command handles it.
All controlled, all optional; the default render is byte-identical to today when none are given.

## 9. Working-state shell backdrop ("CSS Rising Particles", goal 2026-09-21 20:45)

Reference: https://codepen.io/404ryannotfound/pen/bGdYEwG (pure CSS, no JS). The user wants agent
shells to have a darker background with this particle effect WHILE an agent is working.
The effect, verbatim structure:
- container: `background: radial-gradient(ellipse at bottom, rgb(17,29,43), rgb(9,10,15))`, `overflow: hidden`.
- four absolutely positioned 1×1 / 2×2 / 3×3 / 1×1 px "particle" elements whose `box-shadow` lists
  are star fields (≈600 / 200 / 100 / 400 white points spread over a 2560px-tall field); each has an
  `::after` copy offset `top: 2560px` so the loop is seamless.
- keyframes `animParticle { from { translateY(0) } to { translateY(-2560px) } }`, linear infinite, with
  layer durations 60s / 120s / 180s / 600s (slower = farther = parallax).
Library primitive: `RisingParticles` in `src/components/shared/` (root export): props
`{ active: boolean; intensity?: 'low'|'medium'|'high'; seed?: number; className?; children? }`.
Renders the dark gradient surface with the four layers when `active`; when inactive it renders
`children` on the normal surface (a 250ms crossfade of the backdrop, no layout change). Star fields
are generated deterministically from `seed` at render (no 50 KB literal), point counts scaled by
`intensity` and container height; `prefers-reduced-motion` → static field, no animation; the layers
are `pointer-events: none` and sit behind `children`. Tailwind tokens + a small scoped keyframe
(this repo already ships keyframes for other components — follow that pattern; no inline styles
beyond the generated `box-shadow`/`animation-duration` values, which must be set via CSS custom
properties on the element).
Apply it (all "working" = `status ∈ planning|starting|running`):
- `ChatLabShell`: the stream body + prompt line sit on `RisingParticles active={working}`; text
  switches to the light-on-dark palette the terminal preview already uses.
- compute pane (`WorkComputePane`): the live terminal preview block and the Activity/Shell tabs.
- compute `TailPane` / `ShellTerminal` chrome when the computer's status is `running`.
Tests: active vs inactive DOM, reduced-motion, deterministic seed, intensity counts.

## 10. Presentation generator (goal 2026-09-21 21:07) — real `.pptx`, sources from the Documents explorer

Reference: the Codex artifact pane (Active Now `reference/PANES.md` §1 and
`docs/design/active-now/evidence/live-pane-artifact-2026-09-21.png`): banner, REVISIONS segmented
`v1 | v2 | v3 · Generating`, slide preview, `‹ Slide 1 of 12 ›` + slide select, "Open larger preview",
"Open presentation", SOURCES USED rows (`Project documents ↗`, `Transcript — Meeting transcript ↗`).
User instruction: "Sources used should be the documents page explorer. You need to build a
PowerPoint-compatible presentation generator tool to support this."

### 10a. Generator (platform-api, `src/deck/`)
- `DeckSpec` (the contract an agent/LLM step produces, strictly validated):
  ```ts
  { title: string; subtitle?: string; theme?: 'product'|'engineering'|'plain';
    slides: { id: string; layout: 'title'|'section'|'bullets'|'two-column'|'chart'|'quote'|'image';
              title: string; eyebrow?: string; bullets?: string[]; columns?: [string[], string[]];
              chart?: { kind: 'bar'|'line'; labels: string[]; series: { name: string; values: number[] }[] };
              quote?: { text: string; by: string }; notes?: string;
              sources: { documentId: string; anchor?: string; title: string }[] }[] }
  ```
  Every slide cites ≥1 source from the run's inputs; a slide with none is rejected (the generator is
  grounded, never decorative).
- `renderPptx(spec) → Buffer` with `pptxgenjs` (pure JS, no native deps; add to platform-api
  dependencies, pin exact). 16:9, one master with the eyebrow / title / accent underline / footer
  `<deck title> · <n> / <total>` the prototype thumbnail shows; charts via pptxgenjs charts; speaker
  notes from `notes`; the source citations go into each slide's notes and a final "Sources" slide
  (title + document links).
- `renderSlideSvg(spec, slideIndex) → string` — a faithful SVG of the same layout for previews (used by
  the existing preview route; no headless browser).
- Pipeline step handler `deck` (`type:'deck'` node data `{ specFrom: '{{ context.<step> }}' | inline,
  documentId?, title }`): validates the spec, renders pptx + per-slide SVGs, stores the `.pptx` as a
  document revision (binary asset via the existing blob store) under a document of type `presentation`
  in the requester's Documents (created if `documentId` absent; title = spec.title), records
  `revisions[]` + `slides[]` (id, index, title, previewHandle per slide) on the work-graph artifact
  node for that document, and returns `{ documentId, revisionId, slideCount, pptxBytes, previewHandles[] }`.
  As built: the field is `pptxSizeBytes`, not `pptxBytes` (`platform-api/src/deck/DeckStepHandler.ts`).
- Agent-loop steps with `kind: 'deck'` are generated as TWO nodes: an `agent` node (devbox or local,
  toolless when local) whose prompt asks for a `DeckSpec` JSON grounded in the named sources (the
  transcript text and the selected documents' text are placed in the prompt, capped), then the `deck`
  node. Node titles: `Draft slides for <title>` and `Render <title> (.pptx)`.
- Chat command `/deck <what> [#doc …]` (builtin, pipeline `deck-generate`): sources = the `#`-referenced
  documents (composer `onSearchDocuments` → `ComposedMessage.documents`) plus any transcript in the
  conversation's recordings; the client creates the fresh presentation document first, like `/diagram`.
- Routes: `GET /api/documents/:id/revisions/:rev/file` (or the existing asset download) serves the
  `.pptx` with `application/vnd.openxmlformats-officedocument.presentationml.presentation`;
  `GET /api/work-graph/previews/:handle` learns per-slide handles `<nodeId>.<revisionId>.<slideId>`
  (Active Now known gap 1 closes).
- Tests: spec validation (uncited slide rejected), pptx renders and re-opens with a zip listing of
  `ppt/slides/slideN.xml` count = slides, SVG per slide, handler stores the revision and the artifact
  projection lists `slides[]`.

### 10b. Sources = the Documents explorer (host + ui-components)
- `WorkActivityNodeDetail.sections.sources[]` rows are REAL documents: `{ id: documentId, title,
  meta: '<type> · Revision <n> · <folder path>', icon: the type's icon, onOpen → /documents/<slug>
  (revision/anchor when the citation has one) }`, rendered with the same row component the Documents
  page explorer uses (ship/extract that row from the explorer into ui-components if it is page-local);
  a transcript source opens the Recordings page transcript. Sources come from the artifact's
  `sources`/`inputs` in the v2 details (declared by the generator), never inferred in the UI.
- "Open presentation" opens the presentation document (existing `view-document` exchange) whose page
  renders the slide previews (SVG) with the `.pptx` download; "Open larger preview" = lightbox of the
  slide SVG.
- The deck step's source picker (in `/deck` and in the planner's deck step) is the Documents explorer
  search (`onSearchDocuments`), so what the user picks is what the generator cites.

## 11. Backgrounds, corrected (user, 2026-09-21 21:55): ReactBits knock-offs, WebGL, no `ogl` dependency

User: "i wanted the chat to have a codex particle star looking background in agent/console mode
(https://reactbits.dev/backgrounds/particles). just knock off what they did. do a white grey ripple
grid background for the activity node graph canvas (https://reactbits.dev/backgrounds/ripple-grid)."
The CSS `RisingParticles` (§9) stays only as the reduced-motion / no-WebGL fallback.

### `ParticlesBackground` (`src/components/shared/`, root export)
Knock-off of ReactBits `Particles` (ogl → raw WebGL2/WebGL1 here, no new dependency):
props + defaults `{ active?: boolean = true; particleCount = 200; particleSpread = 10; speed = 0.1;
particleColors?: string[] = ['#ffffff','#ffffff','#ffffff']; moveParticlesOnHover = false;
particleHoverFactor = 1; alphaParticles = false; particleBaseSize = 100; sizeRandomness = 1;
cameraDistance = 20; disableRotation = false; pixelRatio?; className?; children? }`.
Behaviour to copy: positions sampled uniformly inside a unit sphere (rejection sampling), scaled
by `particleSpread` with the z axis stretched; the vertex shader drifts each point with sine waves
of `uTime * speed` and a per-particle random seed, sets `gl_PointSize` from base size × (1 +
randomness) attenuated by distance; the fragment shader draws a soft-edged circle (`smoothstep`
on the distance from the point centre) tinted by the particle's colour with a slow sine colour
wobble; `alphaParticles` = gradient alpha instead of a hard edge; the whole cloud rotates slowly
around x/y/z unless `disableRotation`; `moveParticlesOnHover` offsets the camera toward the
pointer by `particleHoverFactor`. Perspective camera at `cameraDistance`, depth test off,
premultiplied additive-ish blending. Background transparent — the host paints the dark ground:
`bg-[radial-gradient(ellipse_at_bottom,#111d2b,#090a0f)]`. `requestAnimationFrame` loop paused
when `active` is false, when the element is off-screen (IntersectionObserver) or the tab is hidden;
context loss handled; `prefers-reduced-motion` → render one static frame, no drift; WebGL
unavailable → `RisingParticles` static fallback. `children` render above the canvas.

### `RippleGridBackground` (`src/components/shared/`, root export)
Knock-off of ReactBits `RippleGrid`: props + defaults `{ enableRainbow = false; gridColor = '#ffffff';
rippleIntensity = 0.05; gridSize = 10; gridThickness = 15; fadeDistance = 1.5; vignetteStrength = 2;
glowIntensity = 0.1; opacity = 1; gridRotation = 0; mouseInteraction = true;
mouseInteractionRadius = 1; lightMode = false; className? }`. Full-screen quad + fragment shader:
uv centred and aspect-corrected, rotated by `gridRotation`; ripple = sinusoid of the distance from
centre minus `uTime`, amplitude `rippleIntensity`, displacing the uv radially; mouse adds a second
ripple with a Gaussian falloff of radius `mouseInteractionRadius` around the smoothed pointer;
grid lines = `1 - smoothstep` on `abs(sin(uv * gridSize * π))` with anti-aliasing by `gridThickness`;
glow = `exp(-dist * k) * glowIntensity`; vignette darkens by `pow(distance, vignetteStrength)` and
`fadeDistance`; `lightMode` inverts so lines are the grid colour on a light ground. The activity
canvas preset: `lightMode`, `gridColor = '#c9ccd6'` (grey lines) on the canvas' existing near-white
surface, `rippleIntensity = 0.03`, `gridSize = 14`, `opacity = 0.8`, `vignetteStrength = 1.2`,
`mouseInteraction = true` — white/grey, subtle, never competing with the nodes. Reduced motion →
static grid (ripple amplitude 0). Same pause/context-loss rules as above.

### Where they go
- `ChatLabShell` and `WorkComputePane`: swap the §9 CSS backdrop for `ParticlesBackground` while
  working (`alphaParticles`, `moveParticlesOnHover`, `particleColors = ['#ffffff','#c7d2fe','#a5b4fc']`),
  `RisingParticles` as the fallback path only.
- `RichChatComposer` `mode === 'agent' | 'terminal'`: the composer surface itself sits on
  `ParticlesBackground` (dark, `particleCount = 120`) with light-on-dark text; and export a
  `ChatColumnBackdrop` wrapper `{ mode, working, children }` the host wraps the message list +
  composer with so the whole chat column goes dark in Agent/Terminal mode (the "console" look).
- `WorkActivityCanvas` (graph/work): `RippleGridBackground` with the activity preset as the canvas
  background layer behind React Flow's nodes/edges (replace or sit under React Flow's `Background`);
  prop `background?: 'ripple-grid' | 'plain'` default `'ripple-grid'`.
Tests: shader compile smoke with a stubbed WebGL context, prop→uniform mapping, reduced-motion path,
fallback path, pause when inactive.

Addendum (user, 22:00): "when I go into agent mode it should switch to that background. jazz up the
app." → `ChatColumnBackdrop` is the centrepiece: composer mode `agent`/`terminal` crossfades the whole
chat column (~300ms) onto the particle field with light-on-dark tokens; `chat` reverses it; `working`
raises particle count/speed and enables hover parallax; reduced motion = instant swap, static field.
Host (§5 follow-up): MessagesPage wraps message list + composer in `ChatColumnBackdrop` keyed on the
composer's controlled `mode`, and keeps `mode` per conversation in the workspace store.

As built (user, 2026-09-22 ~07:05): backdrop is the chat box only — `ChatColumnSurface`
(`frontend/src/components/social/ChatColumnSurface.tsx`) now wraps just the composer node passed as
`ChatPanel`'s `composer` prop, not the message list. Agent/Terminal darkens the compose box alone;
the transcript stays the ordinary light surface in every mode.

## 12. Presentation document type: preview, fixture, edit (loop 72b7b81c, 2026-09-21 22:20)

User: "make sure the ppt detail card in the activity pipeline node view actually works and there is a
skill that can create a representative visual on mock project or transcript data and build a quick
preview and then a new document type which can edit as well … no hand rolling, optimized agentic path."

Platform (deck agent): `POST /api/deck/preview { spec } → { slides:[{id,index,title,svg}], warnings[] }`
(no persistence); `POST /api/documents/:id/revisions { spec, label? } → revision` (renders v(n+1));
`GET /api/documents/:id/revisions/:rev/spec → DeckSpec`; revisions store `spec` and
`sources:[{ documentId, title, kind:'document'|'transcript' }]`; `POST /api/deck/fixture { from:{documentId?,recordingId?,personId?}, title? } → { spec, source:'model'|'fixture' }`
derived from real seeded data through the planner model; `/deck --from …`, `/deck --preview`.
Work graph (artifact agent): presentation rows drive `artifact.revisions[].slides[]`, per-slide
preview handles `<nodeId>.<rev>.<slideId>`, `sources` from the revision, `pending` from a running
`deck` step.

ui-components (after 2.343.0 lands; `src/components/doc-editor/presentation/`, root + `./doc-editor`):
- `PresentationEditor { spec: DeckSpec; onChange(spec); preview: { slides:[{id,svg}] } | 'loading' | { error }; onRequestPreview(spec) (debounced by the host); onSaveRevision(spec) → Promise<revision>; revisions: [{ id, label, createdAt }]; activeRevisionId; onSelectRevision; sources: [...]; readOnly? }` —
  left: slide rail (thumbnails from `preview`, drag to reorder via the library's existing DnD
  primitive, add/duplicate/delete, layout picker `title|section|bullets|two-column|chart|quote|image`);
  centre: the selected slide's SVG preview (same renderer output as the pptx) with an inline
  form beneath (eyebrow, title, bullets as a list editor, two columns, chart series table via the
  library `Table`, quote, notes, sources chips picked from the Documents explorer search); right or
  top: revision tabs (`v1 | v2 | Save as v3`), `Download .pptx`, `Open in presentation view`.
  Composes `PresentationView` (2.342.0) for the read-only surface, `Tabs`, `Button`, `Select`,
  `Table`, `ComposerReferences`-style chips for sources, `DotMeter` for slide count vs cap. No inline
  styles. Keyboard: ←/→ change slide, ⌘S save.
- `DocumentShape` gains `'presentation'`; `NewDocumentModal` offers "Presentation" with a
  "Start from" select (Blank · From a transcript · From a project document — fed by the host's
  `onSearchDocuments`/recordings list) that calls the host's `onCreateFromFixture`.
Host (round 3/4): `/documents/:id` for `type:'presentation'` renders `PresentationEditor` (edit when
the viewer may edit, else `PresentationView`); preview calls `POST /api/deck/preview` debounced
400ms; save → `POST /api/documents/:id/revisions`; "New document → Presentation → From a transcript"
→ `POST /api/deck/fixture` then create the row with v1; the artifact pane's "Open presentation" opens
this route; the seeded "Sprint review" gets migrated by a seed flag `--decks` that renders v1/v2
through the real generator so the demo card shows real per-slide previews.

## 13. Meeting and agenda step kinds (2026-09-22 05:55)

The example instruction plans `meeting` and `agenda` steps; they get real, honest handlers like the deck:
- `meeting` step (`type:'meeting'`): creates the smallest real internal meeting record through the platform's
  existing meeting/video representation (title, attendees resolved from the directory by team name, proposed
  `startsAt`, `createdByRunId`) → `{ meetingId, title, attendees[], startsAt, calendar: 'none' }`; projects as a
  `meeting` node via the meeting source with platform-api as an admitted producer (same mechanism as decks).
  Honest: no directory match → `attendees: []` + notice; no calendar integration → `calendar: 'none'`.
  As built: the step kind string is `meeting:create`, not `meeting` (`platform-api/src/loop/meetingStepHandler.ts`).
- `agenda` step: an agent draft (`{ title, items:[{ text, owner? }] }`) rendered into a real `page` document
  through the existing document creation path (as `/summarize` does), with `artifactRefs` so it projects as a
  `document` node and is cited by the deck step.
  As built: the step kind string is `agenda:write`, not `agenda` (`platform-api/src/loop/agendaStepHandler.ts`);
  its output now also emits `items: Array<{ text, owner? }>` alongside `itemCount` (2026-09-22), so a run card
  can excerpt the agenda without a second read of the document body.
- Planner expansion: `meeting` → one `meeting` node; `agenda` → draft agent node + `agenda` node; chained.
- `[deck-fixture]` also fixtures the meeting and agenda so the local loop completes all four kinds end to end.
