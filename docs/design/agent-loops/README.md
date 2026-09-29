# Agent loops from chat

Checkpoint 2026-09-21 (evening). Goal, in the user's words: start agent loops from the chat; the
chat box turns into a terminal-style lab like the aws-agentcore Computer Lab, with visibility into
context and model; a command such as
`/agent /meeting /agenda create a meeting with X team and create a ppt based on the X meeting and the active board work 200k`
generates a pipeline with the right nodes, opens an agentcore microVM (devbox) session, and executes
it continuously under a 200k context budget.

`BRIEF.md` is the shared contract the four repos were built against (sections 7 and 8 added
2026-09-21 20:30 for the compute-session detail pane and the composer modes). This file records
what landed, what is verified, and what is still open.

Second goal (2026-09-21 20:25): build the Codex detail-view and composer concepts through the
backend — a compute-session pane (runtime breadcrumb, status, owner, Open shell / Reference in
chat, task card, Model / Cost / Context / Environment, Activity | Shell | Workspace with live tail,
progress, artifacts, work item) and chat that can start chats, compute, pipelines and generative
processes from the existing composer (Chat | Agent | Terminal modes, process status line, hints),
without losing the existing patterns (slash commands, `WorkNodePane` chrome). The in-repo
prototype `aws-agentcore/portal/prototypes/active-now/build/index.html` (serve the `prototypes`
folder over HTTP; `file://` is refused by the browser tool) is the layout reference:
`evidence/proto-terminal-inspector.jpg`, `evidence/proto-computer-lab.jpg`,
`evidence/proto-activity-two-efforts.jpg`.

Third goal (2026-09-21 21:07): the artifact pane's SOURCES USED rows are the Documents page
explorer's own documents, and a PowerPoint-compatible presentation generator (real `.pptx`, grounded
in those sources, per-slide previews) backs the deck step and a `/deck` command — `BRIEF.md` §10.

Standing loops (session-only, hourly, expire 2026-09-28): `ccdd649b` at :11 — "keep fixing the activity
node detailed nodes so they work; ui-components backs all UI, no hand rolling"; `72b7b81c` at :41 — "the
ppt detail card in the activity node view actually works; a skill that builds a representative deck from
mock project/transcript data with a quick preview; a presentation document type that can edit" (§12).

## State at 2026-09-28 — the lab is a side pane (read this first)

`/agent …` no longer takes the chat column. The loop is a card in the transcript that streams the phase
(Planning… with a clock → Running step 2 of 4 → Done), the lab opens as the `lab` side pane
(`?panel=lab:<runId>`, `ChatLabShell variant="pane"`), and `ChatLabPill` stays above the composer while the
loop is live and its pane is closed. The message list, the composer and a docked call shelf never leave.
Old `?lab=<runId>` links are rewritten to the pane. Plan and reasoning: `LAB-PANE-PLAN.md`.

## State at 2026-09-22 09:30

**Non-functional requirements (2026-09-22 evening):** `docs/design/nfr/active-now-and-decks.md` measures
latency, fan-out, multi-node correctness, payload, presence and cost for Active Now, agent loops and the deck
path, and holds the ranked backlog the hourly NFR loop works through. First finding, fixed in `560b5002`: the
gateway validator rejected every `work-graph` subscribe, so the panel had never streamed live.

Working in the real app, from real backend data: `/agent …` from the composer → 202 in under a second →
planner (three to four real steps, honest fallback with the actual reason when the mounted `claude`
credentials expire) → devbox loop with the 200k session budget → the chat column as the lab shell
(model, budget meter, step rail, streaming tail, terminal tab, pill after "Back to chat") → run and step
nodes in the requester's Active Now graph with telemetry lines → a `deck` step that renders a real
`.pptx` with per-slide SVG previews stored on the row → the artifact card listing real revisions
(v1 6 slides, v2 7 slides for the seeded Sprint review) with per-slide previews → `/deck --preview
--from transcript` as the quick-preview skill → Agent/Terminal composer modes switching the whole
column onto the WebGL star field, ripple grid behind the activity canvas → compute pane + Computer Lab
tab. Since 01:00: a loop projects as exactly one effort named after its run with all steps, the produced
deck and the workspace as members (the evening's "steps missing" was the outbox drainer starving on
`Limit` + filter, `af3cdb4`; the twin runs were the accept-time pointer row, `1468844`); the planner
surfaces the CLI's real diagnosis (stale mounted credentials → `tilt trigger claude-creds-extract`).
Since 02:00: the ppt detail card is real end to end — light `product`-theme slides drafted by the
model from the seeded Release plan and Planning sync, per-slide previews inline on the row and read
row-first (`af94b65`), a 16:9 frame (ui-components 2.346.0), v1 | v2 | v3 · Generating; the editable
presentation type is live (`PresentationEditor` behind `/documents/:id`, "New document → Presentation"
from blank / transcript / document, `/deck --preview` with the recording picker, Save as vN, Download);
loops frame run + steps + workspace under one effort; the deck's document event is produced,
published and accepted; a loop's effort frames run, steps, workspace and the produced deck with
its revision (verified 05:00). Since 05:25: the example instruction runs END TO END with real
handlers — draft agenda → a real page document, `meeting:create` → a real room with a start time
and roster (a `meeting` node in the requester's graph), draft slides → a real `.pptx` in a fresh
presentation row (verified 08:40, all five nodes completed, agenda and deck distinct documents); the
graph serves ~130 nodes in under a second; `.pptx` bytes survive pod replacements (DDB mirror).
Pins as of 2026-09-22 20:15: ui-components **2.359.0** (`995fe5c1…`, dist/index.js `b027ef52ac2bb0bf55ad5c6de650fb2678fd4188`, dist/hooks.js `63f90c3d…`),
realtime-modules 0.79.0 (`ae1caca4…`) — `frontend/package.json` is the truth. Bare-control sweep re-confirmed after the
`UserPicker` deletion: `<button` 0, `<input` 0, `<select` 0, `<textarea` 0 outside tests (comment lines excluded).
Since 09:30 (overnight loops): the inline-style campaign moved 1,155 → 357 across 28 migrated files with every
missing primitive shipped to ui-components first (2.349.0 → 2.351.0: Button success/info/link, Chip translucent,
InlineMenu, Tabs testId/stretch, compact BarChart, plain Disclosure, FormField ReactNode hint, InlinePanel ref,
Prose) and the frontend re-pinned + adopted (`cd94b8cd` … `ca086cc3`, live check `PROBLEMS []`); the pipeline
editor now shows the generated loop's agent nodes with their Devbox runtime and 200k budget (`b3a1e962`); the deck
path was re-audited through the pod (item 44, all green, `deckApi` gained 18 tests); two long-failing frontend tests
were fixed (`d9c77e45`, `9db4cace`), so `npx vitest run` is fully green. Since 06:00: the ppt detail card exists in
the PIPELINE run view too — `deck`, `meeting:create`, `agenda:write` are first-class editor nodes with config forms, and
a completed run's replay shows the deck card (real slide SVGs through `PresentationView`, pager, revision/slide-count/
size chips, Open presentation, Download .pptx), the meeting card (local start time, "Time proposed", "No calendar",
the handler's honest roster notice) and the agenda card (item 47, `683528fc` … `c9a4f499`). Live findings 46(a)–(f)
closed on the host/platform or queued in the 2.352.0 library batch (item 45, 18 primitives). By 10:10 the
no-hand-rolling campaign is DONE for its two metrics: every `style=` outside tests is the sanctioned dynamic
custom-property form (9 uses), and no bare `<button>`/`<input>`/`<select>`/`<textarea>`/`<style>` remains except
inside `shared/UserPicker.tsx` (the last host copy; 2.356.0 gives the library picker injectable presence/identity/
search so it can go). Frontend pins ui-components 2.355.0 (`3ac24fe4`); 2.354.1 (`0adbf9ed`) fixed the floating
`Drawer`'s click-swallowing wrapper found during adoption; `ui/Panel.tsx`, host `ActivityPanel.tsx`, `shared/{Chip,
SkeletonCard,Modal,EmptyState,ConfirmDialog,Banner,CodeEditor}.tsx`, `pipelines/ui/{Button,IconButton}.tsx` are
deleted for the library's. Platform follow-ups
(`3fc2344`): `agenda:write` emits `items[]` so the run card can excerpt the agenda; the v2 routes test suite loads
again (it never imported Jest's globals — platform-api is Jest, not vitest) and its one stale assertion follows the
documented "named last" effort rule; BRIEF §10a/§13 carry "As built" notes (`705a7af2`). Platform `npm run typecheck`
reports 59 pre-existing errors, all in test files (`videoSessions`, `liveCaptions`, …) — not from this work.
Verified 09:25: the room a loop creates sits inside the run-titled frame ("Agent loop · create a
meeting …", 11 members: run, steps, workspace, agenda page, deck, room) with its card reading
"02:00 · 30 min · No calendar invite". No open defects at this checkpoint; the hourly loops keep
auditing and the remaining ideas are listed under "Open". Open: the `.pptx` bytes are VM-local under Tilt (item 16);
meeting/agenda skills do not exist on the fleet (item 6). Standing hourly loops keep auditing.

## Shape of the vertical

```
chat composer ──/agent …──▶ POST /api/chat/commands/agent/run   (platform-api, builtin command)
                             │  parse grammar → planner (haiku, JSON steps, honest fallback)
                             │  → generated pipeline `chat-agent-loop` (one `agent` node per step,
                             │    runtime 'devbox', contextBudgetTokens) → run
                             ▼
                   DevboxAgentClient ──HMAC──▶ middleware /internal/devbox  (aws-agentcore, :14030)
                             │  one session per run; POST /task {resume:true} until DONE / budget / max turns
                             ▼
       GET /api/agent-loops/:runId {,/tail,/instruct,/shell-url,/stop}  ◀── ChatLabShell (ui-components)
                             │                                               in the chat column, `?lab=<runId>`
                             ▼
       work-graph projection → Active Now graph (run nodes per step, conversation anchor)
```

## Pins and commits (this checkpoint)

| Repo | What | Ref |
| --- | --- | --- |
| ui-components | 2.358.0 `WorkActivityCanvas`/`WorkGraph` `maxEfforts` (default `WORK_ACTIVITY_DEFAULT_MAX_EFFORTS` = 2, `WORK_ACTIVITY_ALL_EFFORTS` = 0 lifts it, focused effort never dropped); `WorkActivityHeader` "Show N of M activities" Select (`effortCount`/`maxEfforts`/`onMaxEffortsChange`); `limitWorkEfforts` exported on `.` and `./graph` | `0e7452d55970831a62e9a254fb939fa3656db6d6` |
| ui-components | 2.357.0 `MessageRow` `contentLayout?: 'inline'\|'block'` (`ChatPanel` passes `'block'` for card bodies, fixing collapsed own-message cards); `setApiBaseUrl`/`getApiBaseUrl` root exports; optional identity/presence contexts | `62bf81a90445645659aefdbcce424922eaa941bd` |
| ui-components | 2.340.0 `ChatLabShell`, `ChatLabPill`, `formatTokens` (root export, xterm lazy) | `ca81e908b7fa129d873483ce739cc826586bc88e` |
| ui-components | 2.339.0 `ComposerReferences`; 2.338.0 composer `privacy` | `713bc077…`, `76da7fcb…` |
| platform-api | devbox runtime on the agent step, `/agent` planner + builtin, `/api/agent-loops` | `ee2fbf9`, `843e8d4`, `4d4a93f`, `080a1f4`, `b9e2779` |
| aws-agentcore | `middleware/src/routes/internal-devbox.ts` (HMAC-only), mock loop | `15a77512` |
| realtime-examples | Tiltfile `AGENTCORE_DEVBOX_URL` | `cc6bdac5` |
| realtime-modules | 0.77.0: `inputs` declared on the lifecycle event schema, `workspace`/`produces` relations for leased step operations | `7dd9893a6e85abc380bf0c6400c57eb5b2eebf31` (gateway root + `src/package.json` `72edb902`; platform `0b3c245`) |
| platform-api | tail `{ boxId }` signing, planner 90s cap + named stops; async planning, restart sweep, pane data (`label`, `startedAt`, `elapsedMs`, `costUsd`, `environment`, `artifacts[]`, `workItem?`), files stream, per-person day list; budget = bound not fault, later steps `skipped`; loops-by-person index rows | `558c49d`, `d315616`, `a5785a7`, `0b3c245`+ |
| platform-api | work-graph projection of chat-command runs (org join), `pipeline-step` records, conversation anchor; leased step operations (`workspace` → terminal + `runs-in`, `produces`), run-anchored effort fallback "Agent loop · <instruction>"; reload-safe step numbers (`loopSteps` in run context) | `9dcafcc`, `0e67aeb`, `6ccb3d3`, `83e3db7` |
| platform-api | `src/deck/`: `DeckSpec` + validator (uncited slides rejected), `renderPptx` (pptxgenjs 4.0.1, real `.pptx`), `renderSlideSvg`, `deck` step handler writing `type:'presentation'` rows to `crdt-documents` (`revisions[]`, `revisionSlides`, `revisionPreviews`) with bytes in the generalized blob store (`putBlob/getBlob`), `/deck` builtin (`deck-generate`), routes `GET /api/documents/:id/revisions{,/:rev/file,/:rev/slides/:slideId.svg}` | `4d63d50`, `5d9cd2a`, `b2ba4ff`, `bdb7471` |
| platform-api | deck preview/fixture/revision routes: `POST /api/deck/preview`, `POST /api/deck/fixture` (model-derived from real documents/transcripts, honest `fixture` fallback with `reason`), `POST /api/documents/:id/revisions`, `GET …/revisions/:rev/spec`; revisions store `spec` + `sources[]`; `/deck --preview`, `--from transcript|documents` | `b74a7b0`, `cb03575`, `74ec5f5`, `a95e429` |
| platform-api | artifact card driven by real presentation rows: per-revision slides as `anchors`, per-slide preview handles `<nodeId>.<rev>.<slideId>`, `sources` from the newest revision's citations, `pending` "Rendering vN" only while a `deck` step runs; step-node projection read before the trigger normalises the definition (`616d42d`) | inside `a95e429`, `616d42d` |
| platform-api | deck step declares `artifacts[]` → `PipelineArtifactReference[]` on the step event (`src/pipeline/declaredArtifacts.ts`); artifact card unions projected `change` revisions with the row's own `revisions[]` (oldest first per the v2 validator) with `sources[].kind` | `6d749e1`, `565fbdb`, `ea63be5` |
| realtime-examples | `scripts/seed-active-now-decks.mjs` + `--decks` on the scenario seed: the demo "Sprint review" v1/v2 are now REAL decks (haiku-drafted from the seeded Release plan + Planning sync transcript via `POST /api/deck/fixture`, rendered through `POST /api/documents/:id/revisions`; 6–8 slides, 89–127 KB `.pptx`), v3 stays the pending/failed story; the plain re-seed no longer overwrites real revisions | `9be55b25` |
| platform-api | per-slide SVG inlined on the presentation row (`StoredSlide.svg`, 300 KB cap per row), `slidePreview()` row-first then blob, deck/pptx blobs proven to land in `IMAGE_BLOB_DIR`, store logs its class + directory; reader tolerant of missing bytes; step ids use `::`, denials name source/field, settled runs hold no lease | `d70261c`, `a640c41`, `90f2778` |
| ui-components | 2.344.0 `PresentationEditor` (slide rail with reorder/add/duplicate/delete, per-layout form, live preview, uncited slides block save, revision tabs, download, ←/→ and ⌘S), `DocumentShape 'presentation'`, `NewDocumentModal` Presentation + "Start from" (`onCreateFromFixture`), `Avatar` `glyph`/`icon` | `7a493bf227914408cf68eec9005c3ba113c6874f` |
| realtime-examples `frontend/` round 3 | pin 2.343.0; `ChatColumnBackdrop` at the `ChatColumnSurface` seam keyed on the per-conversation composer mode — Agent/Terminal turn the whole chat column into the star-field console, Chat reverses it; ripple grid behind the activity canvas in split, full and standalone; reduced-motion static field | `8bbefd67`, `d03b7a86` |
| realtime-examples | `seed-active-now-decks.mjs --force`: re-renders v1/v2 under the same labels when slides lack inline `svg`; per-slide preview `…v2.release-readiness-chart` verified 200 image/svg+xml | `ca6cac21` |
| platform-api | effort membership follows the source-written containment (`runId::stepId`), so a run's steps, workspace and produced artifact frame together even when the queue projects a step before its run; a settled run settles its steps (no lease, no operation; 0-iteration steps claim none) | `8a497cb` |
| platform-api | deck source `kind` from what the handler knows (transcript ids from the reader/fixture, never id spelling); planner prompt requires every provided material to be cited, `warnings[]` "<material> was provided but not cited" on fixture/preview; loop planner retries once after a silent CLI exit, stderr drained and carried on the error | `c8ae95e`, `7f4a763` |
| platform-api | one run node per loop: the accept-time row that points at the executor run no longer projects as a run of its own; a loop whose planner never answered is named from its kept definition snapshot (existing twins age out with the day partition — the pipeline source has no delete lifecycle) | `1468844` |
| platform-api | outbox drainer pages with `ExclusiveStartKey` — the old `Limit + status filter` scan examined only the first 25 rows in table order, so once a batch of kept terminal rows sat ahead, every poll came back empty and lifecycle rows stayed `UNPROCESSED` silently (335 rows found in `social-outbox`) | `af3cdb4` |
| platform-api | a merged effort is named by its run node (earliest run only as fallback); nodes reached from exactly one effort by a source-declared relationship join it — the produced deck, its revision, the devbox workspace | `0b280f2` |
| platform-api | the devbox workspace node was projected but denied by the pipeline ACL (a bare session id matched no run); now addressed `runId::sessionId`, one per run, shared by its steps | `465852b` |
| realtime-examples `frontend/` round 4 | pin 2.345.0; `/documents/:id` opens `PresentationEditor` for the creator and `PresentationView` for others (`deckApi.ts`: debounced preview, save as vN, spec, download); "New document → Presentation" drafts through `/api/deck/fixture` first (Blank · From a transcript · From a project document) and says when the model did not write the slides; `/deck` gains the conversation's recording picker and a private `--preview` card whose "Save as document" is the only path to a stored deck; explorer rows read `v2 · 7 slides`; the `#` glyph is an `Avatar glyph`; artifact pane: a refused `view-document` exchange now toasts, "Preview unavailable" split into loading vs no-bytes, slide fetches 32 → 10 | `90c460ed`, `3fa87e6a` |
| platform-api | `locateTarget`: one person on two day partitions resolves to the newest day (the deck node lived on 09-21 and 09-22, so "Open presentation" 404'd as "ambiguous"); two people on one id still discloses nothing | `3295f83` |
| realtime-examples | seed: the Planning sync recording is listable (`lobbyName dm:dev-connor:dev-frank`, participant fan-out rows), demo decks forced to the light `product` theme (`#FFFFFF` / `#6D4AFF`) | `5eda7228` |
| platform-api | recordings compose state: every projected attribute aliased (`segments` is a DynamoDB reserved word), failed joins logged with ids; plain `GET /api/recordings` reports `transcriptStatus: 'ready'` for the seeded recording | `855f0f6` |
| realtime-modules | 0.78.0: a source declaration lists every service allowed to publish it — `document` names the gateway as primary and admits `platform-api`; identity unchanged (a gateway- and a platform-published lifecycle for one id are the same node) | `0169261fa740c41121648891c82f79c3df08af12` (gateway `c7989537`; platform `3f04dd9`) |
| platform-api | consumer accepts either declared writer and checks the publisher OWNS the row (platform-api only for deck-store rows); `revision-saved` emitted off `pipeline:step:deck:produced` with `producedByRunId`, and from the revisions route without a run | `3f04dd9`, `6a47bd1` |
| ui-components | 2.346.0 `ImageThumbnail` `rounded-full` only for square; artifact pane and node thumbnail frames `aspect-video rounded-lg` (the black ellipse) | `0a19407a4ea98721f035370e8ed0b2f53172fa53` |
| realtime-examples | `seed-active-now-decks.mjs`: retries (3×, backoff) and self-heals a partial v1-only re-render — the 03:45 regression was a platform restart mid-run, every seeded slide carries inline `svg` again | `d176d2d9` |
| platform-api | document lifecycle enqueue is logged (`document lifecycle enqueued { documentId, revisionId, producedByRunId }`) and a produced hook for a non-deck-store document warns and stops; the silent emit was the image predating `3f04dd9` | `d2a0f88` |
| platform-api | fork-branch uniquing treated an iteration summary as a prior execution, so every agent step's completion was filed as `agent:s1:2` (two summaries, doubled tools, a stray replay credit) — a branch is now a step that already completed and completions merge; every exit of the deck-produced hook is logged | `3528e5e` |
| platform-api | source-account joins bind a person to a source, not to a writer: publisher and consumer resolve a document's join under the source's account producer whichever admitted writer speaks; the chat command's document join is written under the same producer | `8248e1c` |
| platform-api | consumer producer rule: the envelope names the publishing service, the payload the observing one; both must be writers the source admits and must agree (the old check compared the envelope against the source's primary writer, so a truthful platform-published deck was refused) | `3620171` |
| platform-api | work-graph per-slide preview resolves row-first through `slidePreview()` (blob second), warns only when both are empty | `af94b65` |
| realtime-examples `frontend/` round 5 | pins ui-components 2.346.0 + realtime-modules 0.78.0 (served: the artifact pane's slide is a light 16:9 rectangle) | `1c62b886` |
| platform-api | the `.pptx` is mirrored to the DDB blob store (same key, idempotent) whenever the configured store is not DDB; `revisionFile()` reads configured-store first, durable copy second; a render over the DDB item cap is refused with the reason; startup names the resolved store | `8461326` |
| platform-api | `meeting:create` (real hangout room, team resolved from the directory, attendees, proposed `startsAt`, `calendar:'none'`, honest notices) and `agenda:write` (validated draft → real `page` document through the collaboration channel, cited by the deck) step kinds; planner expands `meeting`/`agenda`; `[deck-fixture]` pins an agenda too | `0f31a7e` |
| realtime-examples `frontend/` round 5 | live check prints real console messages | `da985545` |
| realtime-modules | 0.79.0: `meeting-scheduled` lifecycle (a room waiting for its people → `idle`), same node as its later attendance (identity = meeting id) | `ae1caca4594d0602ab42a601e5f9f5b5f9897ab4` (platform `1132626`; gateway `c8425994`; frontend `b53be15b` with a "Scheduled" badge for `meeting` + `idle` + no `startedAt`) |
| platform-api | v2 request authorization and activity read in bulk: ids collected first, one filtered Scan per table per pass, one `BatchGetItem` for documents, memoized membership/compute checks, per-target work in parallel — frank's 101-node day serves in 293–506 ms (was 25–80 s; the old path scanned `pipeline-runs` two items per round trip per node); `WORK_GRAPH_PROFILE=1` logs phase durations; pattern in `.agent/DDB_PATTERNS.md` | `0a8a81e` |
| platform-api | `/agent` carries `organizationId`; `meeting:create` falls back to `WORK_GRAPH_ORG` / `default-org` with a notice, tries a person when the team is not in the directory, the fixture pins team and time | `81af68e` |
| platform-api | ACL authorization scans page fully (were two rows per round trip); withheld-under-load nodes explained | `94865bc` |
| platform-api | `GET /api/agent-loops/:runId` enumerates the generated nodes per plan step (`agent:`, `agenda:write:`, `meeting:create:`, `deck:`) with status/`error`/`errorDetail`/`result`, run-level `error` + `errorNodeId`; a drift-guard test pins the enumerator to the real definition | `b2c024b` |
| platform-api | a booked room is authorized by the people it concerns (creator + roster) instead of only its recording's participants — a room that has not happened yet was being withheld from everyone at read time; card attendees resolved through the directory; the `trigger` warn is gone | `12cfa77` |
| platform-api | `HangoutRoom.startsAt` / `durationMinutes` persisted when a loop schedules a room; `meeting:create` returns `startsAt`, `durationMinutes`, `timeSource: 'given'|'proposed'` | `bbf993c` |
| platform-api | the deck step files a fresh presentation when its `documentId` resolves to a non-presentation row (`displacedDocument`, notice, cites the page); `agenda:write` always mints its own id | `b8cfec0` |
| platform-api | the booked-room authorization fallback restored inside the batched meeting ACL (the batch rewrite had dropped it; the image had carried the old dist) — a room no recording decides is authorized by its creator and roster, memoized per request | `79124c5` |
| platform-api | a produced anchor folds into the effort that produced it (a loop-created room no longer anchors its own); the `produced` edge to a room now resolves (the step had declared `meeting:<id>` while the source projects the bare room id); meeting cards read `scheduledFor`/duration/attendees from the room ("18:00 · 30 min", "No calendar invite"), never as `startedAt` | `31022eb` |
| platform-api | a produced room folds into the effort framing the producing step's RUN, and naming runs after every fold (the run wins whenever the frame holds one; steps and produced things never name a frame with a run) | `1681fb5` |
| realtime-examples `frontend/` | `PipelineRunsPanel.tsx` migrated off inline styles (64 → 0; 1138 → 730 lines) onto `Button`, `IconButton`, `Card`, `Stack`/`Inline`, `StatusPill`, `Tabs`/`TabPanel`, `Checkbox`, `SectionLabel`, `EmptyState`; two documented non-mappings (a sidebar-filling root, a native `<details>` disclosure) | `5d465595` |
| realtime-examples `frontend/` | `PipelineRunDiff.tsx` migrated off inline styles (63 → 0) onto `CollapsibleSection`, `StatusPill`, `Card`, `Table*`, `Stack`, `Inline`, `SectionLabel`, `EmptyState`, `SkeletonCard`; no missing primitives | `ee91414c` |
| realtime-examples `frontend/` | `ContextInspector.tsx` migrated off inline styles (65 → 0; 1487 → 1273 lines) onto token classes + `Chip`/`CODE_TONE_SOFT`; ui-components carries an unexported reference port of this panel (`d54341d8`) tied to its own event-stream context — used for parity, not swapped in | `5c47d3c5` |
| realtime-examples `frontend/` | `PipelineRunComparePage.tsx` migrated off inline styles (46 → 0) onto `StatusPill`, `Chip`, `Table*`, `Inline`, `SectionLabel`, `EmptyState`, `SkeletonCard`; the per-row diff disclosure stays a native details/summary (a test reads its content unopened) — a candidate for the new `Disclosure` | `77e4e495` |
| realtime-examples `frontend/` | `PipelineEditorPage.tsx` migrated off inline styles (58 literals + 16 `CSSProperties` constants → 0) onto `Button`, `IconButton`, `StatusPill`, `Inline`, `Stack`, `SectionLabel`; four documented non-mappings (a success-tone `Button`, a compact disclosure, translucent code badges, popovers without portal/focus-trap) | `440e5467` |
| realtime-examples `frontend/` | the artifact pane's source rows take the explorer's document title ("Release plan · Custom") with the graph's disclosure-safe label only as a fallback; revision/folder lines omitted honestly when the row has none | `3adf196c` (`evidence/live-sources-explorer-2026-09-22.png`) |
| realtime-examples `frontend/` | pin ui-components 2.348.0; `PipelineRunsPanel` root → `InlinePanel`, its JSON disclosure and the compare page's diff rows → `Disclosure` (native details semantics kept, tests unchanged) | `afef5eef` |
| realtime-examples `frontend/` | `ReviewMode.tsx` migrated off inline styles (55 → 0) onto `Button`, `Card`, `Chip`, `StatusPill`, `Avatar`, `Stack`, `Inline`, `Textarea`, `EmptyState`; review statuses map to `StatusPill` states via a bounded `statusTone()`; a pre-existing defect noted — approving a section POSTs 201 but the review refetch does not reflect it (item 35) | `2a43e3a9` |
| realtime-examples `frontend/` | `ReaderSectionCard.tsx` migrated off inline styles (37 → 0) onto `Card`, `SectionLabel`, `Chip` with tone-mapped badges; compact borderless toggle rows kept as token-classed elements (documented) — a compact `Disclosure` density (item 34) would absorb them | `3bce8b72` |
| realtime-examples `frontend/` | `PipelineRunReplayPage.tsx` migrated off inline styles (40 → 0) onto `StatusPill`, `Chip`, `Checkbox`, `DropdownMenu` (replacing a hand-rolled popover), `EmptyState`, `IconButton`, `Inline`, `SectionLabel`, `Stack`, `Button`; the tab bar stays hand-built because `Tabs` exposes no per-item `data-testid` (item 36); a pre-existing crash noted (item 37) | `c60ef4db` |
| realtime-examples `frontend/` | `PipelineMetrics.tsx` migrated off inline styles (33 → 0) onto `PageHeader`, `KPIGrid` + `StatCard`, `LoadingState`, `EmptyState`, `Card`, `SectionLabel`, `Chip`, `Inline`, `Button`; the two recharts mini bar charts stay raw (the library `BarChart` forces axes/legend/single colour — item 38) | `89beda47` |
| realtime-examples `frontend/` | `CommentThread.tsx` migrated off inline styles (32 → 0, one CSS-custom-property border) onto `Avatar`, `Button`, `StatusPill`, `Textarea` + tokens; two documented deviations (flat avatar colour; an info-toned solid `Button` — item 39) | `591fcfe1` |
| realtime-examples `frontend/` | `ReaderMode.tsx` migrated off inline styles (31 → 1, the progress bar width as a custom property) onto `Card`, `SectionLabel`, `Avatar`, `StatusDot` + tokens; `PresenceAvatars` deliberately not used (its per-user mode glyph would change the look) — its commit was swept into the 2.349.0 pin commit by a concurrent agent (content verified) | in the 2.349.0 pin commit |
| realtime-examples `frontend/` | pin ui-components 2.349.0; `PipelineEditorPage` Publish → `Button variant="success"`, patch history → `Disclosure density="compact"`, debug badges → `Chip translucent palette="code"`, validation/overflow popovers → `InlineMenu` (a `useClickOutside` hook retired); left with reasons: `ReaderSectionCard` borderless rows (compact `Disclosure` still draws a border/tint — item 40), `ReviewMode` text links (no `variant="link"` — item 40) | `af1369f8` |
| realtime-examples `frontend/` | `PipelineStatsPage.tsx` migrated off inline styles (24 → 0) onto `PageHeader`, `SegmentedControl`, `KPIGrid` + `StatCard`, `LoadingState`, `EmptyState`, `Card`, `SectionLabel`, `Table*`; the app's local `shared/EmptyState`/`SkeletonCard` copies replaced by the library's | `be6567d5` |
| realtime-examples `frontend/` | `TriggerConfig.tsx` migrated off inline styles (21 → 0, four `CSSProperties` constants removed) onto `FormField`, `Input`, `Select`, `Stack`, `Inline`, `Button`; two spots keep token-classed divs because `FormField.hint` is `string`-only and exposes no test id (item 41) | `9cbd0472` |
| realtime-examples `frontend/` | `AllRunsPage.tsx` migrated off inline styles (19 → 0) onto `PageHeader`, `InlineAlert`, `EmptyState`, `Table*` (`TableRow clickable` replaces hand-rolled hover), library `Chip` replacing the local `shared/Chip` | `d43e42a7` |
| realtime-examples `frontend/` | `RunsTable.tsx` migrated off inline styles (21 → 0) onto `Table*`, `StatusPill`, `Chip`, `Checkbox` (shift-range selection via its `onChange` modifiers, retiring a mouse/key shim), `Button`, `IconButton`, `Inline`, `ConfirmDialog`; `scripts/check-uic-classes.mjs` caught two hover classes no stylesheet emits | `71d41984` |
| realtime-examples `frontend/` | `BigBrotherPanel.tsx` (the `/dashboard` route) migrated off inline styles (19 → 0) onto `KPIGrid`+`StatCard`, `StatusDot`, `Card`, `SectionLabel`, `Chip`, `Table*`, `EmptyState`, `LogStream` (the whole live-event column); the route is wired with `rooms={[]}` today, so the rooms table is only exercised by typecheck/build (item 42) | `2598b273` |
| realtime-examples `frontend/` | `canvas/ConfigPanel.tsx` migrated off inline styles (20 → 0) onto `InlinePanel`, `Button`/`IconButton`, `Inline`/`Stack`, `StatusPill`, `EmptyState`; kept: a hand-built equal-width tab row (`Tabs` has no per-item className / `stretch`), the Docs tab's scoped `<style>` for `docsContent.tsx`'s bare tags, and a passthrough div because `InlinePanel` forwards no ref (item 43) | `2b176d15` |
| realtime-examples `frontend/` | artifact preview loading state is a 16:9 `SkeletonCard` ("Loading preview…"), never the "unavailable" copy; `previews.tsx`'s key separators spelled as `\u0000` escapes instead of literal NUL bytes (the file diffed as binary) | `1624a1e8`, next commit |
| ui-components | 2.350.0 `TabItem.testId`, `Tabs.getItemTestId`, `TabPanel` `data-testid` — hosts with tab-id e2e specs can stop hand-building tab bars | `bb994e70c6ff9dd38c56d57c627ff19518491769` |
| ui-components | 2.349.0 `Button variant="success"`, `Disclosure`/`CollapsibleSection` `density="compact"`, `Chip translucent`, `InlineMenu` (CSS-anchored, no portal, no focus trap) — the migration gaps from item 34 | `1f2b826729b02f8672f93adc2f2a4019ffa40764` |
| ui-components | 2.348.0 removes the vendored host pipeline pages (`PipelineRunDiff`, `PipelineRunComparePage`, `DiffStepTable`, `DiffOutputViewer`, `DiffMetadataHeader`, `CompareStepMatrix` — no consumer imported them); keeps `ContextInspector` (live inside `PipelineEditorPage`); `packaging.test.ts` records `@dnd-kit` as real dynamic peers | `a5d03531ac3ace4a88d92eaebfd594c26e91b5cf` |
| ui-components | 2.347.0 `InlinePanel` (fills its parent, no portal/fixed width) and `Disclosure` (native details/summary, controlled or uncontrolled, tones) — the two primitives the migration proved missing | `fee3ae07ff27b83f7210b8909f00db9435dc6544` |
| ui-components | 2.345.0 `LogStream` honours `tone="transparent"` on its outer card, so the lab shell and compute pane show the particle field through the stream | `00355a8b04918766f876e9eec4e1811b6fa6134b` |
| ui-components | 2.342.0 `PresentationView` (read-only deck); 2.343.0 `ParticlesBackground`, `RippleGridBackground`, `ChatColumnBackdrop` (ReactBits shaders on raw WebGL, `RisingParticles` as fallback), `WorkActivityCanvas.background='ripple-grid'` default | `5098322a`, `79c21ce52a5f4998f6f73de154a26e1bfdf38731` |
| realtime-examples `frontend/` round 2 | compute pane (node → run via `view-run`), Computer Lab tab (`panel.view=lab`), composer Chat/Agent/Terminal + ⌘K palette, explorer-enriched source rows, `/documents/:id` presentation view, per-slide previews, derived sharing copy, audit swaps, panel width fix | `a4c3b69d`…`e5e7b1c5` |
| ui-components | 2.341.0 `WorkComputePane` (+ `WorkActivityNodeDetail.compute`, `WorkActivityHeader.view/onViewChange/viewNote`), `RichChatComposer` modes/processes/hints/sendOptions/onShellCommand, `RisingParticles` working-state backdrop applied to `ChatLabShell`, the compute pane, `TailPane`, `ShellTerminal` | `4c6bf35f60904d1003b4cb0a3e1019aaae2f8ff8` |
| aws-agentcore | workspace files endpoints on the internal router, mock writes a real `notes.md` | `145de868` |
| realtime-examples `frontend/` | `/agent` command, `useAgentLoop`, lab mode (`?lab=<runId>`), `ChatLabPill`, planning state, chat column ≥340px; pins ui-components 2.340.0 + `@xterm/*` | `f08416c5`, `9f0d7df3` |

## Verified so far

- **Backend loop, end to end (curl as `dev-frank`, 2026-09-21 20:23 local):**
  `POST /api/chat/commands/agent/run` → 202 with `card.lab { model: 'sonnet', contextBudgetTokens: 200000, steps }`;
  `GET /api/agent-loops/<runId>` → `status: completed`, `iterations: 4`, `contextTokens: 145800`,
  `lab.runtime: 'devbox'` with a real session/box id from the middleware; the pipeline `chat-agent-loop`
  is listed by `GET /api/pipelines` and the run by `GET /api/pipelines/chat-agent-loop/runs/<runId>`.
  The middleware ran in `MOCK_AGENTCORE=true`, so the "agent" output is the mock loop (frames carry
  `mock: true`); the platform ↔ middleware seam, session lifecycle, budget accounting and stop reasons
  are real.

- **Planner (second run, 20:37):** with the 90s cap the planner answered in ~21s with three real steps
  for the example instruction: "Schedule platform team meeting" (meeting), "Create presentation agenda"
  (agenda), "Build PowerPoint deck" (deck) — `card.lab.planSource: 'planner'`. That run was then lost
  because the platform's node process was restarted mid-run (see open item 7).

- **Third run (21:06, after async planning `d315616` and the projection `9dcafcc`/`0e67aeb`):** POST answered 202
  in under a second with `planSource: 'pending'`; `status: 'planning'` for ~35s; planner produced three steps
  ("Schedule meeting with platform team", "Prepare meeting agenda", "Create PowerPoint presentation"); step 1
  completed after 4 iterations (145.8k / 200k); `/tail` streamed the re-framed stream-json frames (`mock: true`);
  `artifacts: [notes.md 1249 B]`, `costUsd: 0.0756`, `environment: 'devbox:task'`, `label`, `startedAt`, `elapsedMs`
  all present. Defects found in that run are open items 9–11.

- **In the real app (frontend agent, run `41181560…`, as frank, 21:15):** `evidence/live-lab-command-2026-09-21.png`
  (the composer's `/agent` command entry), `live-lab-shell-…` and `live-lab-budget-…` (the lab replacing list and
  composer: `● Running · sonnet · 146k / 200k context · 4 turns`, notice "Mock runtime", four real planner steps with
  the running one lit, Stream | Terminal tabs, MOCK-badged tail frames; the meter moved 0 → 146k), `live-lab-terminal-…`
  (Terminal tab after "Connect terminal", labelled mock shell), `live-lab-pill-…` (Back to chat: the `/agent` card in
  the thread and the loop pill in the composer), `live-lab-width-…` (chat column 426px at 1506px, was 165px),
  `live-lab-run-page-…`, `live-lab-graph-…`.

- **Fourth run (21:39, image with async planning, leased operations, deck generator):** planner in ~30s
  (two steps: "Schedule meeting with platform team", "Create presentation deck"); s1 `complete` after 4
  iterations at 145.8k, s2 stopped `budget` after 2 iterations at 215.8k; run status `budget`, `costUsd 0.114`,
  `artifacts: [notes.md]`. Work graph for dev-frank now shows the loop as an effort "Agent loop · create a
  meeting …" (run-anchored fallback), the `#general` conversation node, and the two earlier planning-killed
  loops as "Pipeline run · error" — see open items 13–16.

- **Fifth run (22:05, image with the deck-step expansion `f0a94a5` and the run-cache fix `8f2b6e0`), instruction
  carrying `[deck-fixture]`:** planner in ~60s → three nodes "Create and conduct platform meeting" (agent, `complete`,
  4 iterations, 145.8k), "Draft slides for Create PowerPoint presentation" (agent, `budget` at 180.8k — the 90% guard
  stopped it before a further task), "Render Create PowerPoint presentation (.pptx)" (`deck`, completed). `produced:
  [{ documentId 22e8d126…, revisionId v1, slideCount 4 }]`; `GET /api/documents/22e8d126…/revisions` lists the
  presentation with four slides; the `.pptx` downloaded as
  `application/vnd.openxmlformats-officedocument.presentationml.presentation`, 71,924 bytes, a valid zip with
  `ppt/slides/slide1..4.xml` (`evidence/loop-3ff85439-deck-v1-2026-09-21.pptx`), and the title slide's SVG served
  (`evidence/loop-3ff85439-slide-title-2026-09-21.svg`). Run status `budget`, cost 0.0948. The graph closed the run
  node as `completed` (budget = bound reached); a loop started from the app the same evening anchored on `#general`
  with two members, while this API-started one still anchored on itself with one member and no `lines`.

- **Loop `ccdd649b` pass 1 (22:15, read-only audit of `frontend/src` work-graph, lab, explorer, recordings):**
  no inline styles anywhere in those paths; eight small hand-rolled spots (an empty state and a `#` glyph in
  `MessagesPage.tsx`, a checkbox, a bare button and two bordered divs in `RecordingsPage.tsx`, a bordered wrapper and
  a pagination row in `DocumentListPage.tsx`, two state spans in `ComputeCapabilitySessionPage.tsx`) and three
  fabricated literals in the panes (`panes.ts:565` "Shared with you", `panes.ts:545` "Shared",
  `WorkGraphPanel.tsx:516` "Shared work · newest first") — handed to the running host round to derive from the
  v2 details or replace with `EmptyState`, `Switch`, `Button`, `Panel`, `Inline`, `StatusPill`. No polling that a
  realtime-modules hook already covers.

- **22:30 — local DynamoDB bounded and re-seeded.** The DDB-local pod had been OOM-killed ten times in five days
  with no resource limit; `59ed733e` caps the JVM heap (`JAVA_TOOL_OPTIONS=-Xmx640m`) and sets a 1Gi limit.
  Tilt re-rendered the chart at once and REPLACED the pod, which drops the emptyDir: all local tables were
  recreated by `dynamodb-setup` and the Active Now scenario re-seeded (Connor's graph back to 11 nodes, 94 pipeline
  ids listed). Anything written to local DDB earlier tonight and not seeded — the produced presentation
  `22e8d126…`, tonight's loop rows and any ad-hoc documents — is gone; the archived `.pptx` and SVG in
  `evidence/` are the record. Lesson: a helm values change under Tilt is a pod replacement, so seed afterwards.

- **Frontend round 2 captures (22:40):** `evidence/live-compute-pane-2026-09-21.png` (Frank Davis · Yours · BUDGET,
  `sonnet · ctx 90% · $0.0948`, Activity | Shell | Workspace), `live-computer-lab-…` (queue card, LAB bar, rail, live
  shell pane), `live-composer-modes-…`, `live-composer-agent-…`, `live-composer-terminal-…`, `live-quick-open-…`,
  `live-particles-…`/`live-particles-pane-…` (the CSS field, pre-2.343.0), `live-presentation-view-…` (a real
  generated 4-slide deck rendered read-only). Two real bugs found by the captures and fixed: the panel body
  collapsed to 0px (`OwnerWorkGraphControls` without `shrink-0`), and every deck page resolved the cover instead of
  the selected slide.

- **Sixth run (22:39, image with declared artifacts, the revision union and the run-cache fix):** `POST /api/deck/preview`
  live (200); loop with `[deck-fixture]` → three nodes, deck rendered (`produced: [{ 9d9fff04…, v1, 4 slides }]`,
  revision `sources[]` and `hasSpec` present). Graph: the run node closes on `budget`, but API-started loops still
  project one node with `members: 1`, no `lines`, `fresh: true` — the consumer denies a step event
  (`work-graph-projection-v1 … Work graph event denied: invalid-payload`), under investigation (open item 13).

- **22:50 — the demo artifact card is real:** Connor's v2 snapshot lists the Sprint review artifact with `v1` (6 slide
  anchors) and `v2` (7 anchors), `pending v3 · generating`, and a Transcript source, all from the `--decks` seed's
  generated revisions (per-slide preview handles verified below).

- **Seventh run (23:20, image with `90f2778`/`a640c41`/`d70261c`):** zero consumer denials; the loop's step nodes
  reach frank's graph with live telemetry lines — "Sonnet · 145k / 200k · 4 iterations", "Cloud workspace · <session>",
  "Sonnet · 0 · 0 iterations · stopped: budget" — and the deck node "Render Create presentation deck (.pptx)"
  produced `37746d8b…` v1 (4 slides). Left: the steps are not yet members of the loop's effort (`members: 1`), ended
  steps still read fresh, and the `--decks` seed's idempotency kept the pre-inline rows so per-slide previews still
  404 until a forced re-render (both handed out).

- **Loop `72b7b81c` pass 2 (23:35) — quick preview from a transcript works:** `POST /api/chat/commands/deck/run` with
  `--preview --from transcript` and the seeded Planning sync recording answered 202 in ~20s with a `deck-preview`
  card, `persisted: false`, `specSource: 'model'`, a six-slide spec (Sprint Review, Release Risks, Risk Documentation
  Requirements, Gateway Change, Rollback Strategy, Next Steps) every slide citing "Planning sync", the honest warning
  "Every slide cites the same source", and the title slide's SVG thumbnail
  (`evidence/deck-preview-from-transcript-title-2026-09-21.svg`). Without a named recording it answers 400 with
  "needs a document (reference one with #) or a recording" — the host's recording picker is round 4.

- **Frontend round 3 captures (23:40, swiftshader WebGL):** `evidence/live-agent-mode-switch-before-2026-09-21.png` (light
  column) → `live-agent-mode-switch-after-…` (the whole column near-black under the drifting star field, `data-theme=dark`,
  Chat | Agent | Terminal segment, hints row, process line), `live-terminal-mode-…` (console with the `$` prompt),
  `live-ripple-grid-canvas-…` (Active Now split, grey ripple grid behind five efforts), `live-lab-particles-…` (a running
  loop over the field), `live-reduced-motion-…` (static field). One library defect flagged for 2.345.0: the lab stream's
  `LogStream` card keeps a white `bg-surface` slab over the field (in progress).
- **Loop `ccdd649b` pass 2 (23:45, `active-now-live-check.mjs`, PROBLEMS []):** meeting, agent, terminal and artifact
  panes all render from the re-seeded data with the prototype copy ("Transcript ready · Planning sync · 08:30–09:00 ·
  2 speakers", "Presentation agent running · Creating the next revision of Sprint review", "Tests running in cloud
  terminal · WORK-144"), actions present (Open larger preview, Open presentation, Open in Recordings, Ask in the
  recording, Inspect available v2, Reference in chat).

- **Eighth run (00:05, image with `8a497cb`):** effort membership by containment works — the app-started loop
  "find the tests that failed intermittently…" frames as one effort anchored on `#general` with 10 members (run, steps,
  workspace, artifact), an older loop's render step merged into its run's effort (members 3), and every settled step
  reads `fresh: false` with no lease. Loops projected before the fix keep their single-member framing.

- **Ninth run (00:25, image with `c8ae95e`/`7f4a763`):** the fixture route honestly reported the real planner problem —
  "claude is not authenticated in this environment: Not logged in … the mounted credentials have gone stale; re-extract
  them (`tilt trigger claude-creds-extract`)" — and fell back to the static deck (every slide still cites Release plan /
  Planning sync, `transcriptIds` classified correctly); the loop planner fell back for the same reason. Credentials
  re-extracted and the run repeated (below). Note for operators: the loop and fixture planners run the `claude` CLI in
  the platform pod on mounted credentials that expire; the honest fallback is by design, the actionable message now
  reaches both paths.

- **00:35, credentials re-extracted:** `POST /api/deck/fixture` from BOTH the Release plan document and the Planning
  sync recording now answers `source: 'model'`, six slides, both materials cited ("Release Plan" and "Planning Sync"),
  `warnings: []`. The loop started in the same window died at planning because the planner-error commit landed
  mid-run (live_update restart); a clean run follows.

- **Tenth run (00:45, clean, fresh credentials, no edits in flight):** planner in ~30s → "Create platform team meeting
  agenda", "Conduct platform team meeting", "Draft slides for Create presentation deck", "Render Create presentation
  deck (.pptx)"; steps 2–3 stopped `budget` (shared 200k session), the deck rendered anyway from the fixture spec
  (`produced: b451f69f… v1, 4 slides`). Graph: the loop appears as TWO efforts with different run titles (open item 17).

- **Eleventh run (01:23, pod live-updated to `1468844`):** planner (four steps incl. "Draft slides for Create PowerPoint
  presentation" / "Render … (.pptx)"), deck produced (`38f22928… v1`, 4 slides) — but none of its nodes reached the
  graph: the announce logged, no denials, only three lifecycle rows drained in 25 minutes across two live-update
  restarts (open item 18, in progress). Earlier loops keep their split framing (they age out).

- **Twelfth run (01:45, pod live-updated to `af3cdb4`):** the outbox backlog drained within a minute (frank's graph 19 →
  34 → 39 nodes, older loops merged into their own frames) and the fresh loop `ea168fd8…` ("Prepare platform meeting
  agenda", "Schedule and conduct platform team meeting", "Draft slides for Create PowerPoint presentation", "Render
  Create PowerPoint presentation (.pptx)", deck `33ca69e1… v1`) projects as ONE effort "Agent loop · create a meeting …"
  with five members. Left: merged efforts of older loops take a step's title, and the produced document / workspace
  nodes are not yet members (handed out as the final projection nits).

- **Loop `ccdd649b` pass 3 (01:55):** zero inline styles across `work-graph/`, `components/social/`, `chat/commands/`,
  `MessagesPage.tsx`; all four panes render; the artifact pane lists v1 | v2 | v3 | v4 · Generating (a v3 was appended
  tonight by live editor testing on the seeded doc) and still shows "Preview unavailable" for its slides with empty
  console errors — the host-side preview fetch is the one visible defect on the ppt card (in the running host round).

- **Thirteenth run (02:05, pod at `0b280f2`):** merged efforts are titled after their run ("Agent loop · …", 5 members
  each); member kinds are still `run` only because frank's graph holds no `document` node for any produced presentation
  and no `terminal` node for any devbox workspace — the pipeline source declares them but projects neither (open item 19).

- **Frontend round 4 captures (02:20, `evidence/*-2026-09-22.png`):** `live-presentation-editor` (a real bullet edit
  redraws the slide, 2122 → 2175 SVG bytes), `live-presentation-save-v3` (Save as v3 lands in the revision tabs),
  `live-new-presentation-modal` (Blank · From a transcript · From a project document), `live-presentation-from-document-created`
  (a deck genuinely drafted from the Release plan), `live-presentation-view-frank` (read-only for a viewer),
  `live-pane-artifact` (the pane showing a real title slide). The pane's "Preview unavailable" was the platform's blob
  copies vanishing with the pod: the `--decks --force` re-render at 02:25 (image with inline SVG) now serves
  `…v1.title-slide` and `…v2.release-readiness-chart` as 200 image/svg+xml durably.

- **Loop `ccdd649b` pass 4 (02:30, after the durable re-render):** the artifact pane renders a real slide preview in the
  live app (`evidence/live-pane-artifact-real-slide-2026-09-22.png`; live check `preview in pane 1`, revisions back to
  v1 | v2 | v3 · Generating), one residual empty console error to chase.

- **Loop `72b7b81c` pass 3 (03:41):** editor, quick preview and fixture skill verified earlier tonight; the two open
  items on the ppt card (seed writing slides without inline SVG; ellipse preview frame) are in progress with their
  agents; the recordings list fix landed, so the transcript picker now has the seeded Planning sync.

- **Fourteenth run (04:20, image rebuilt on realtime-modules 0.78.0):** the loop's effort now frames the devbox
  workspace (`members: 5, kinds ['run','terminal']`); the produced deck's `document` node still does not appear
  (item 19 stays open pending confirmation that the image carried `6a47bd1` and that the lifecycle emit fires).

- **Fifteenth/sixteenth runs (04:50, image on realtime-modules 0.78.0):** loops frame run + steps + workspace
  (`members: 6, kinds ['run','terminal']`); still no `document` node and zero `work-graph.document` outbox publishes on
  the pod — the deck's lifecycle emit is not firing on the live path (item 19 reopened; with the projection agent).

- **Loop `ccdd649b` pass 5 (05:15, library side):** `ChatLabShell`, `ChatColumnBackdrop`, `WorkComputePane`,
  `PresentationEditor`, `ParticlesBackground`, `RippleGridBackground` carry zero inline styles; the one `style={{` in
  `RisingParticles` sets the generated star-field `box-shadow`/duration as CSS custom properties (allowlisted with its
  reason in the library's static-style check, per BRIEF §9).

- **Loop `ccdd649b` pass 6 (05:20):** with the reader fix live, the artifact pane renders its slide again
  (`evidence/live-pane-artifact-durable-2026-09-22.png`, `preview in pane 1`, v1 | v2 | v3 · Generating), and the live
  check's console capture now prints real messages (one "Failed to load resource: 404" left to attribute).

- **Seventeenth run (05:00, image with `3620171`, run entirely from inside the pod):** the deck's document lifecycle is
  produced, published and accepted; frank's graph now holds `document` nodes for the produced decks ("Create PowerPoint
  presentation", completed, 1 revision) and the loop frames as one effort with `members: 9, kinds ['change','document',
  'run','terminal']` — run, steps, workspace, the produced deck and its revision. Item 19 closed.

- **05:50 — day rollover handled:** the seeds are keyed to the local day, so the 22nd's scenario was seeded with real
  decks (`active-now-2026-09-22-sprint-review` v1/v2, 8 slides on v2) and the 21st's deck re-rendered with the mirror.

- **Frontend round 5 captures (06:10, `evidence/r5-*-2026-09-22.png`):** the artifact pane with a real light title slide
  in a 16:9 frame, all slide previews 200; the node card's deck thumbnail a rounded rectangle (272×153, no ellipse);
  the lab shell showing the particle field through the stream (captured in the planning state); the Sprint review node
  card now carries the real light slide thumbnail in a rounded rectangle with `v1 | v2 | v3 generating` chips and the
  "First draft · 09:27 · Shared" footer — the prototype's card anatomy from real data
  (`evidence/r5-live-node-thumbnail-2026-09-22.png`). Not captured:
  the loop's effort frame with the produced deck — frank's own graph now takes 25–80 s to serve (open item 24).

- **06:20 — four-kind loop on the image with `meeting:create`/`agenda:write`:** inconclusive — the pod took a
  live-update SIGTERM 35 s into planning (agents editing platform src) and the loop was honestly failed as orphaned
  ("agent loops orphaned by a restart were failed"); to be re-run once the meeting lifecycle and the slow-graph fix
  are in and no edits are in flight.

- **Loop `ccdd649b` pass 7 (07:05):** the live check now follows the local day (`8b6fac6c`, `ACTIVE_NOW_DAY` to
  override); on the 22nd's scenario all four panes render with a real slide preview, but the seed had landed in the
  failed-run story (the `/doc` run failed during a restart) — re-seeding; yesterday's partition lost its meeting,
  transcript and Release plan nodes (open item 25). Frank's graph (108 nodes) fetches in ~480 ms including kubectl.
- **Four-kind loop (07:00, image with realtime-modules 0.79.0):** the planner produced four steps but classified
  agenda / meeting / deck correctly; `meeting:create:s2` ran and failed (dead-lettered, no error surfaced) and the
  summary showed the plan ids instead of the generated nodes (open item 26).

- **07:20 — today's scenario re-seeded (run-complete):** the live check on the 22nd shows "Generating v3 · v2 is available",
  a real slide preview in the artifact pane, all panes rendering and `PROBLEMS []`.

- **Eighteenth run (07:45, image with `81af68e`/`b2c024b`/`94865bc`):** the loop **completed** with all its generated
  nodes — `meeting:create:s1` "Schedule platform team meeting" (completed), `agent:s2` "Draft slides…" (complete),
  `deck:s2` rendered `9c47c93d… v1` (4 slides) — and the summary enumerates the real nodes. The produced deck is a
  `document` node in frank's graph; the created room does not yet appear as a `meeting` node (being traced).

- **Twentieth run (08:40, image with `b8cfec0`/`79124c5`) — the example instruction end to end:** `agent:s1` draft →
  `agenda:write:s1` (page `47acbce5…`), `meeting:create:s2` "Conduct platform meeting" (completed), `agent:s3` draft →
  `deck:s3` (presentation `bd71a915…` v1, 4 slides) — agenda and deck are distinct documents, and frank's graph now
  holds `meeting` nodes for the loop-created rooms (idle). Remaining nits: those meetings anchor their own
  single-member efforts and carry no detail lines yet.
- **Nineteenth run (08:10, image with `12cfa77`/`bbf993c`):** every kind ran and completed — draft agenda →
  `agenda:write` (a real page), `meeting:create` (a real room with `startsAt`), draft slides → `deck` (v1, 4 slides) —
  and the effort frames them; two defects found: the deck step rendered onto the agenda page's document id instead of
  a fresh presentation row (open item 27), and the created room still does not appear as a `meeting` node (item 6
  reopened for the read path).

- **Loop `72b7b81c` pass 5 (08:15):** a loop-produced deck (`9c47c93d…`, rendered 05:46 on a pod replaced several
  times since) serves everything the editor route needs — `revisions` (type presentation, v1, hasSpec), `/spec`
  (200, 1.2 KB), `/file` (200, 71,924 B `.pptx` from the DDB mirror), `/slides/title.svg` (200) — so the editable
  presentation type works for generated decks, not only the seeded one.

- **Twenty-second run (09:25, image with `1681fb5`):** the loop's room "Conduct platform team meeting" is a member of
  the run-titled effort (11 members) with lines "02:00 · 30 min" / "No calendar invite"; rooms created before the fix
  keep their own frames and age out with the day. Item 28 closed.
- **Twenty-first run (09:05, image with `31022eb`):** `meeting:create:s1` → the room's card now reads
  "02:00 · 30 min" / "No calendar invite" and the room joins a frame with the loop's steps — but that frame took a
  step's title ("Create PPT from meeting and board work") and the run-titled effort lists the loop without the room
  (open item 28, last nit). The three rooms created before the fix keep their own single-member frames and age out.

- **Loop `ccdd649b` pass 8 (09:45):** the Active Now / lab / presentation surfaces stay at zero inline styles, but a
  whole-frontend sweep counts **1,155** `style={{` in legacy pages — top files `pipelines/ContextInspector.tsx` (65),
  `pipelines/PipelineRunsPanel.tsx` (64), `pipelines/PipelineRunDiff.tsx` (63), `pipelines/PipelineEditorPage.tsx` (58),
  `doc-editor/ReviewMode.tsx` (55), `pipelines/PipelineRunComparePage.tsx` (46). Started the migration with the page
  the loop's "Open run" lands on (`PipelineRunsPanel.tsx`); the rest is open item 29. Today's scenario was re-seeded
  after the rebuilds had failed its pending `/doc` run.

- **10:05 — pass 8 follow-up:** the refused connections during the previous check were a transient proxy hiccup
  (platform, gateway, Vite and middleware all answer); after the re-seed the artifact pane again reads
  "Generating v3 · v2 is available" with a real slide, all panes render, one residual 404 to attribute.

- **10:20 — the residual console errors, attributed:** the live check now names failed requests (`ad65fd70`): the
  "connection refused" bursts were the browser hitting `http://localhost:13001` directly while the Tilt forward
  flapped, the `ERR_ABORTED` entries are navigation aborts, and the one real 404 is the host asking
  `/api/agent-loops/active-now-2026-09-22-run-9` for a seeded pipeline run that is not a loop (open item 30).

- **10:35 — pane check clean:** with the loop-provenance gating live, the artifact pane shows its slide and the
  only remaining console entry was a navigation-aborted graph fetch, which the live check now ignores as benign.

- **10:55 — pane copy honesty:** during a forward flap the artifact pane said "This image is no longer stored" although
  the 22nd's cover and per-slide handles all serve 200 from inside the pod — the pane maps a failed fetch onto the
  no-bytes copy (open item 31, fix in progress: 404 keeps that copy, network failures say "Preview could not be
  loaded" with Retry).

- **Loop `72b7b81c` pass 6 (11:10):** the 22nd's demo deck cites both explorer documents — the artifact pane's
  "Sources used" lists "Transcript · Meeting transcript" and "Project documents" (the Release plan) — so the
  "sources = the documents page explorer" goal holds on real seeded data; the Project documents row lacks its
  `<type> · Revision n` meta (open item 32).

- **11:50 — clean pane check on the 2.348.0 pin:** artifact (real slide preview, v1 | v2 | v3 · Generating), meeting,
  agent and terminal panes all render with the prototype copy and `PROBLEMS []`
  (`evidence/live-pane-artifact-clean-2026-09-22.png`).

- **Working note (12:40):** with several agents committing from one shared checkout, the git index raced twice and a
  concurrent agent's finished file was swept into another agent's commit (content verified, attribution mixed). Later
  rounds stage by path and commit immediately; a per-agent worktree is the durable fix.

- **Loop `ccdd649b` pass 9 (13:05):** inline styles down to 552 (from 1,155); all four Active Now panes render on the
  2.349.0 pin with `PROBLEMS []`. Next targets after the in-flight files: `BigBrotherPanel.tsx` (19),
  `dev/SimulatorPanel.tsx` (18), `CanvasCursorBoard.tsx` (18), `PipelineRunsPage.tsx` (17), `nodes/llm/LLMConfig.tsx` (17).

## Open at this checkpoint

1. `GET /:runId/tail` answered 502: the platform signs the GET with the principal body while the
   middleware verifies `{ boxId }` (fix in progress, platform side).
2. The planner returned the single-step fallback ("Planner answered with nothing") although the
   `claude` CLI answers in the pod in ~2s; the client's toolless `done` text is empty (fix in progress).
3. The run does not yet project into the requester's Active Now graph (no conversation anchor for a
   chat-only run) — in progress.
4. Frontend lab mode (`/agent` command, `ChatLabShell` in the chat column, `ChatLabPill`, chat column
   width in the four-pane split) — in progress; evidence goes to `evidence/`.
5. Real agentcore runtime: the loop has only been exercised against the mock; `DEVBOX_RUNTIME_ARN` and
   `DEVBOX_ALLOWED_MODELS` on a deployed middleware are required for real microVM sessions.
7. **Loop durability across platform restarts.** Under Tilt the platform image uses `live_update`
   (`Tiltfile` ~line 402: sync `../platform-api/src` → in-container restart), so every source edit
   SIGTERMs the node process; a run that was mid-iteration is gone (`GET /api/pipelines/chat-agent-loop/runs/<id>` → 404,
   orphan scan skipped it as outside its window). A long-running budgeted loop must survive this:
   persist the loop record at 202 time, resume or honestly fail orphaned loops on start, and stop the
   devbox session it owned. Smoke-test only while no agent is editing `platform-api/src`.
8. The `/agent` POST blocked for the planner's 20–90s; planning is being made asynchronous
   (202 immediately, `status: 'planning'`).
9. Step 2 failed with 0 iterations the moment step 1 completed, and the run's devbox session was torn down in
   the same second — the shared session must outlive individual steps (platform fix in progress).
10. `GET /api/agent-loops?person=…` 500s on local DynamoDB (`triggeredBy-startedAt-index` does not exist) —
    replace the GSI query with a per-person-day index row (in progress).
11. `work-graph.pipeline.lifecycle.v1` outbox rows fail event-catalog validation (`payload.inputs` not allowed)
    since the projection added source-declared inputs, so no run/step nodes reach the graph yet (in progress).
12. Tilt's port-forward on :13001 wedges on pod replacements and, by 10:40, also under plain load; restarting the
    Tilt daemon clears it every time, and the browser sees it as `ERR_CONNECTION_REFUSED` because
    `VITE_PLATFORM_API_URL` targets :13001 directly. Durable fix to consider: expose platform-api on a stable
    local port outside Tilt's forwarder (hostPort/NodePort in the local overlay). Verify through `kubectl exec …
    wget` inside the pod when in doubt.
13. ~~Graph: step nodes never landed / no effort membership~~ — closed 00:05. Root causes: the run/step id
    separator `#` was outside the work-graph id grammar (`[A-Za-z0-9][A-Za-z0-9._:-]*`), so every `pipeline-step`
    record was refused as `invalid-payload` while the producer logged clean publishes (now `::`, `90f2778`); and
    membership followed cross-source edges that were dropped when a step projected before its run (now by
    containment, `8a497cb`). Denials name source and field; settled runs and steps hold no lease.
18. ~~Lifecycle rows not reaching the projection~~ — not the restarts: the outbox drainer's `Limit`+filter scan
    starved once terminal rows filled the first page; fixed `af3cdb4` (pages until the batch fills). This also
    explains the evening's intermittent "steps missing" and the split efforts on older loops.
17. ~~One loop projects as two efforts~~ — closed 01:45 (`1468844` + `af3cdb4`); remaining nits: effort title
    precedence for merged frames and artifact/workspace membership (in progress).
19. ~~No `document`/`terminal` node for the produced deck and workspace~~ — closed 05:00 (`465852b`, realtime-modules
    0.78.0, `3f04dd9`, `6a47bd1`, `8248e1c`, `3620171`): the loop's effort frames run, steps, workspace and the
    produced deck with its revision.
20. ~~"Open presentation" 404s for the presentation's own node~~ — closed (`3295f83`).
21. ~~Seeded recording not listed~~ — closed (`5eda7228`, `855f0f6`).
23. ~~Per-slide previews vanishing with pod replacements~~ — closed 05:15 (`af94b65`): the reader now resolves through
    the store's row-first `slidePreview`; cover, `.v1.title-slide`, `.v2.title-slide` all 200 from inside the pod with
    distinct payloads per slide. (The row always carried the inline `svg`; the reader only looked in the blob.)
22. ~~Ellipse preview frame / dark demo theme~~ — ui-components 2.346.0 (`0a19407a…`, frontend re-pin in round 5) and
    the `product`-theme seed (`5eda7228`).
24. ~~Slow graph~~ — closed 06:50 (`0a8a81e`): 101 nodes / 98 details in 293–506 ms live.
25. ~~Yesterday's partition "lost" nodes~~ — nothing was lost (`94865bc`): the 09-21 graph reads 12 nodes with meeting,
    transcript and both documents; the 7-node reading was transient withholding while dynamodb-local was refusing
    connections (the contract withholds what it cannot authorize). Real weakness fixed: the ACL scan paged two rows
    per round trip, slow enough to withhold under load — now full bounded pages.
26. ~~Meeting step failed silently / summary listed plan ids~~ — the loop context lacked `organizationId`
    (`81af68e`: carried now, honest fallbacks) and the summary now enumerates the generated nodes with errors
    (`b2c024b`); the four-kind verification loop is running on the rebuilt image.
27. ~~Deck wrote onto the agenda page~~ — closed (`b8cfec0`).
28. ~~Produced room folded into a step-titled frame~~ — closed 09:25 (`1681fb5`).
29. Inline styles: the `style={{` literal is down from 1,155 to ~15 real uses (comments and the sanctioned dynamic
    CSS-custom-property form excluded), but the honest metric is any `style={` — 106 across 25 files at 07:40, because
    several files carry `CSSProperties` constants (`MyMentionsPanel` 17, `QuickInsertPopover` 10, `UserPicker` 9,
    `MentionDropdown` 9, `PipelineCanvas` 6, `PaletteRail` 6, `NodeSummary` 6, `Panel` 6, `CodeEditor` 5 …) and the
    07:20 singleton pass only renamed a few into constants (not accepted). Also found: `pipelines/ui/Button.tsx` and
    `IconButton.tsx` are local duplicates of the library's. Three sweeps in flight (canvas trio; mention dropdown +
    lists; canvas host + toolbar + chat strip + the ui/Button prune). Landed: `MentionDropdown` → library re-export
    (`6c71c41f`), `TaskList` (`c8ac09e3`), `SectionList` (`12a69e4a`), the decisions select arrow into `index.css`
    (`17dc3de5`), `pipelines/ui/{Button,IconButton}.tsx` deleted (no importers, `704073c3`), `PipelineCanvas`
    (`99a7761c`), `CanvasToolbar` → `Toolbar`+`IconButton` (`0f602928`), `ChatSidePipeline` (`f833486c`), the canvas trio (`QuickInsertPopover` → `InlineMenu`+`SearchInput`,
    `PaletteRail` → `Stack`/`IconButton`/`Tooltip`, `NodeSummary` → `Card`/`Chip`/`Prose`); that pass also found the
    quick-insert popover could never open by double-click (React Flow's d3-zoom dblclick listener stops propagation
    before the wrapper hears it) — fixed with `zoomOnDoubleClick={false}`; honest `style={` count 46 at 08:20 → at
    09:10 only `UserPicker` 9, `Panel` 6 (2.354.0 re-pin), `CommentThread` 1, and eight sanctioned custom-property
    uses remain — and at 06:35 `Panel` is **deleted** (`b9c610ef`) and `UserPicker`'s 9 are gone (chips onto
    `Chip onRemove`/`removeLabel`, layout onto `Stack`/`Inline`, dropdown and rows onto token classes), leaving
    `CommentThread` 1 plus the sanctioned uses. Shared swaps landed: `ConfirmDialog`/`Banner` deleted (`9fd13c7e`, `919a19e8`), `CodeEditor` deleted
    for the library's (`9ea07bbd`, six node configs repointed), `MyMentionsPanel` onto `Tabs`/`Avatar`/`Chip`/`StatusDot`
    (`fd1d22dc`). `UserPicker` stays even AFTER 2.355.0. That release did port the host's identity handling
    (`metadata.userId ?? clientId`, so a reload no longer changes the id and two tabs no longer double-count one
    person), but the blocker was never the markup: the library component calls the LIBRARY's
    `useIdentityContext()`, which THROWS when the library's own `IdentityProvider` is not mounted — this app
    mounts its own, a separate `createContext` — so it would crash the approval config, and its
    `usePresenceContext()` splits the same way. Its profile search also reads `VITE_SOCIAL_API_URL` resolved at
    the LIBRARY's build time where this app uses `VITE_PLATFORM_API_URL` (the dev proxy hides it, a real build
    would not, and the fetch failure is swallowed). Needs `presenceUsers` + `idToken` as optional props that win
    over the contexts — the load-bearing half, since a baseUrl alone still throws — plus a `searchUsers?:
    (query, signal) => Promise<ProfileSummary[]>` seam or a `baseUrl?: string` that wins over the build-time env
    the way `ActivityPanel`'s now does. 2.356.0 shipped exactly that (`presenceUsers`/`idToken`/`searchUsers`/
    `baseUrl`), so `components/shared/UserPicker.tsx` is **deleted** (`acebe49a`): `ApprovalConfig.tsx` now
    imports the library `UserPicker` directly and wires the host's `usePresenceContext`/`useIdentityContext`
    plus `utils/platformApi`'s `PLATFORM_API_URL` through as props. Side effect to know: a live check accidentally bumped the `chat-agent-loop`
    pipeline's version v3 → v5 (content reverted byte-for-byte) after `TagEditor` →
    `InlineMenu` (`2522a05a`) and the `CanvasContextMenu` anchor → `--pos-*` (`6986d629`).
    `work-graph/__tests__/computeSession.test.tsx` flakes only under parallel load (3/3 alone) — and — the next campaign,
    started 07:05 — bare form controls outside tests: 90 `<button>` → 62, 28 `<input>` → 22, 6 `<select>` → 5,
    5 `<textarea>` → 4 after the first batch (`IncomingCallToast`, `RoomsPage`, `TagEditor` → `Chip onRemove`,
    `UserPicker`, `RoomAdminPage` → `Input`/`Textarea`/`Slider`); the pipelines batch landed (`PipelineEditorPage`
    `bcfe266d`, `ContextInspector` → `Tabs` `71f9f534`, `CanvasContextMenu` → `InlineMenu` `7bac87bc`,
    `PipelineOverview` `56f88790`, `PipelineRunDiff` inside `6c71c41f`); the final sweep converted 20 more files
    (doc-editor rows, comment thread, reader renderers, `SocialPanel`, `PipelineCard`'s row checkbox onto
    `Checkbox onChange(checked, modifiers)` from 2.354.0). At 08:50: 7 `<button>` (all in files other agents hold),
    4 `<input>`, 1 `<select>`, 0 `<textarea>`. 09:30: the file pickers are `FileUploadDrop` (`06e475e4`,
    `3462a122`), the decisions status is a pill `Select` (`b54ceb01`), `PipelineCanvas` lost its last bare button and
    its component-scoped `<style>` block (`681aaf8e`, rules now in `index.css`) — then `a0d9a883` (section title → `Input`, tag
    suggestions → `Button`): 1 `<button>` + 2 `<input>` left, all in `shared/UserPicker.tsx`. The 2.355.0 re-pin
    (`3ac24fe4`, dist/index.js `19e573ca…`, resolves people by `metadata.userId`) did NOT delete that file — see
    the blockers under the adoption list — but its bare `<button>` is gone onto `Chip onRemove`; the two
    `<input>`s are the already-migrated `Input` and its own native element. No `<select>`/`<textarea>`/`<style>`
    outside tests. Sanctioned
    exception: `shared/CodeEditor.tsx`'s textarea drives a hand-built line-number gutter — swap the whole file for the
    library `CodeEditor` when its pipelines importers are free; likewise `shared/UserPicker.tsx` (the library ships the
    same signature) (pipelines editor/compare, doc-editor ReviewMode, …) against the global
    no-hand-rolling rule — migrating file by file: `PipelineRunsPanel.tsx` (`5d465595`), `PipelineRunDiff.tsx`
    (`ee91414c`), `ContextInspector.tsx` (`5c47d3c5`), `PipelineRunComparePage.tsx` (`77e4e495`) done;
    `PipelineEditorPage.tsx` (`440e5467`), `ReviewMode.tsx` (`2a43e3a9`), `ReaderSectionCard.tsx` (`3bce8b72`),
    `PipelineRunReplayPage.tsx` (`c60ef4db`), `PipelineMetrics.tsx` (`89beda47`), `CommentThread.tsx` (`591fcfe1`),
    `ReaderMode.tsx` (in `af1369f8`), `PipelineStatsPage.tsx` (`be6567d5`), `TriggerConfig.tsx` (`9cbd0472`),
    `AllRunsPage.tsx` (`d43e42a7`), `RunsTable.tsx` (`71d41984`), `BigBrotherPanel.tsx` (`2598b273`),
    `ConfigPanel.tsx` (`2b176d15`), `PipelineRunsPage.tsx` (`10364d20`), `SimulatorPanel.tsx` (`e1d8905d`),
    `LLMConfig.tsx` (`5d1857a0`), `CanvasCursorBoard.tsx` (`3a9d533e`), `RunsFilterBar.tsx` (`3a4ed3a2`),
    `VersionDiffModal.tsx` (`dd33a180`), `TemplatesModal.tsx` (`daf708f9`), `AgentConfig.tsx` (`12e32f3a`),
    `ChecklistReaderRenderer.tsx` (`395581bd`), `ApprovalConfig.tsx` (`bee73132`), `TasksReaderRenderer.tsx`
    (`e724749d`) done — 28 files. Frontend pinned to 2.351.0 in `cd94b8cd`; adoption in `c3fadd1f` (replay
    tabs), `7b02e5c0` (ConfigPanel), `55c66e98` (editor tab row), `c3ebd10b` (Prose), `cf1fdf8e` (info/link),
    `9cd0ae17` (plain Disclosure), `4cf1d0bc` (rich hints), `ca086cc3` (compact BarChart), `79ba0c28` (ApprovalConfig
    chip remove → `Button variant="link"`). `ActionConfig.tsx` (`31602772`) done — 29 files. In progress:
    the third shared prune (`ConfirmDialog`, `Banner`, `UserPicker`,
    `CodeEditor` — each has only `pipelines/**` importers left; swap after the pipeline-node work lands);
    `TasksEditorRenderer.tsx` (`e7087dec`), `RichTextReaderRenderer.tsx` (`78be3929`), the tail sweep
    (`CursorCanvas`, `ImagePickerInput`, `IconPicker` → library re-export, `ReactionsOverlay`, `ReactionButtons`,
    `PendingApprovalsPage`, `CursorModeSelector` → `SegmentedControl`; 7 commits), `ServerStepConfig.tsx` (`c33d2e55`),
    `ConditionConfig.tsx`, `ErrorDisplay.tsx` (`94da85cc`), `LiveOutputPanel.tsx` (`2b5f3d9d`),
    `VideoCallPanel.tsx` (`6c9c1576`, onto `HangoutLayout`), `doc-editor/ActivityFeed.tsx` (`102d0b0f`), the
    file-upload/link-block/diagram reader renderers now one-line re-exports of the library's byte-identical files
    (`5c8fc1e9`, `fbe45f98`, `21accd23`);
    `EditorModals.tsx` (two `ConfirmDialog`s), `shared/Modal.tsx` deleted (byte-identical to the library's, `d97621c1`),
    `shared/EmptyState.tsx` deleted (`ad2f6d06`), `shared/ShortcutsHelp.tsx` kept for its app-specific rows but on
    `Modal`/`Chip`/`Stack` (library `ShortcutsHelp` needs a `sections` prop — 2.352.0 item 15), ForkConfig's range →
    `Slider`; `ForkConfig.tsx` (`0cb2ddec`; its native range → `Slider`
    follow-up queued), `DecisionsEditorRenderer.tsx` (`abf8b7f4`), `ChecklistEditorRenderer.tsx` (`ef06e576`),
    `FileUploadEditorRenderer.tsx` (`5a907e4a`; `FileUploadDrop` skipped because its hidden input exposes no test id —
    2.352.0 item 14), `DiagramEditorRenderer.tsx` (`b1c66040`), `TableOfContents.tsx` (`c5116f33`), `ReaderSummary.tsx` (`ec4d71be`), `DecisionsReaderRenderer.tsx` (`69bfec2c`), `LinkBlockEditorRenderer.tsx` (`000f9f8a`),
    `TextCursorEditor.tsx` (`729e0d11`), `VersionHistoryPanel.tsx` onto `Drawer` (`353f01a3`), `MyMentionsPanel.tsx`
    (`c55f567a`, local `Panel`'s dead `Button`/`IconButton` deleted),
    `nodes/RetryPolicyEditor.tsx` (`5a61c31e`), `ErrorPanel.tsx` (`27fadf6f`), `doc-editor/SectionBlock.tsx`
    (`7b7bcef4`, its hand-rolled `AvatarStack` deleted for `PresenceAvatars`), `doc-editor/SectionComments.tsx`
    (`3ee32e99`),
    `TaskItemRow.tsx` (`729e68a8`), `LoginForm.tsx` (`59a42db1`), `SignupForm.tsx` (`b2048fe4`), `JoinConfig.tsx`
    (`b15b694e`), `TransformConfig.tsx` (`868d2906`), `canvas/ErrorOverlay.tsx` (`a4c49425`),
    `canvas/PipelineOverview.tsx` (`62211521`), `ActivityPanel.tsx` (`66f75986`), `TableCursorGrid.tsx` (`bfa473b9`)
    done — 76 files. The last local composite, `components/ui/Panel.tsx`, is **deleted** (`b9c610ef`): 2.354.0 extended
    Drawer's `hasHeader` guard to the floating branch and added `closeLabel`/`modal`/`trapFocus`/`backdrop`, and 2.354.1
    (`0adbf9ed`) stopped the backdrop-less wrapper swallowing clicks for the whole page. The library gap on the 2.352.0
    batch — the library's own `ActivityPanel` inlines `getBaseUrl()` to "" at build time, so its REST hydration no-ops
    for consumers with no override — closed in 2.354.0 with `baseUrl`/`fetchActivity`/`onError`, and the host's
    `components/ActivityPanel.tsx` is **deleted** (`6a9e5549`). `d5af8269` raised
    testing-library's async budget to 5s: under load ~11 the first page test in a file paid the cold transform inside
    the 1s default and read as a regression. The library exports no `CanvasCursorBoard`/`CursorCanvas` (an earlier agent's claim was
    wrong), so the host cursor board keeps its `.cursor-board-*` rules. ui-components 2.351.0 shipped
    (`8a71c841e00dc08cdf4be7d29e9e5713ff2c2d58`, dist/index.js `fe447ed1…`: Button info/link, compact BarChart, plain
    Disclosure, FormField ReactNode hint + hintTestId, Tabs stretch/itemClassName, InlinePanel ref, Prose); the frontend
    re-pin that adopts them is in progress. `AgentNodeData` in the frontend lacked the platform's `runtime` and
    `contextBudgetTokens`, so the editor showed the generated loop's agent nodes without runtime or budget — `b3a1e962`
    adds both (Runtime select, Devbox-only budget field with `k` hint, `'budget'` stop reason, 5 tests).
    `d9c77e45` fixed the one failing frontend test (the activity fixture's meeting now carries `startedAt`, so the
    0.79.0 "Scheduled" badge does not fire on a meeting that already happened). Library gaps surfaced so far: `InlinePanel` + `Disclosure` (shipped 2.347.0), a success-tone
    `Button` variant, a compact `Disclosure` density, code-palette translucent `Chip` tones, a non-portal popover
    (item 34). Library gaps surfaced: a sidebar-filling `Panel` variant and a `Disclosure`
    composite (in progress).
    `components/shared/` is now down to `IconPicker.tsx` (library re-export), `ShortcutsHelp.tsx` (thin `sections`
    wrapper) and two text helpers: `Chart.tsx`, `TagEditor.tsx` and the `ToastProvider.tsx` shim were deleted for the
    library's (`b932854c`, `355ac030`, `eefcdd52`).
30. ~~Compute pane asked the loop API for every run~~ — closed: `useNodeCompute` fetches `/api/agent-loops` only when
    the `view-run` route names `pipelineId === 'chat-agent-loop'` (the platform reads it off the run row); other runs
    render the ordinary pane with no call. `VITE_PLATFORM_API_URL=http://localhost:13001` bypassing the Vite proxy
    is by design (`.env`), which is why forward flaps show as browser connection errors.
31. ~~Pane labelled a failed fetch as "no longer stored"~~ — closed (`6b8c0e3f`): 404 keeps that copy; network
    failures say "Preview could not be loaded." with Retry.
32. ~~Source row without meta~~ — closed (`3adf196c`): the enrichment now sets the title from the explorer too; the
    row reads "Release plan · Custom" (this document has no revision/folder data to show).
33. ~~Vendored host pipeline pages in ui-components~~ — removed in 2.348.0 (`a5d03531…`).
34. ~~Library gaps from the migrations~~ — shipped in 2.349.0 (`1f2b8267…`); the frontend re-pin applying them is
    in progress.
35. ~~Review verdict never showed~~ — closed (`32aeef15`): the page handed `ReviewMode` the CRDT awareness client id
    as `userId` while the server stamps reviews with the JWT `sub`, so the reviewer's own verdict never matched;
    now the identity user id.
36. ~~`Tabs` without per-item test ids~~ — shipped in 2.350.0 (`bb994e70…`); the replay page's tab bar migrates with
    the next frontend re-pin.
37. ~~Executor Log tab crash~~ — closed (`a472417f`): the library's `ExecutorLog` reads the library's own event-stream
    context, not the app's; the tab now mounts ui-components' `EventStreamProvider` (no live transport — replay is
    historical, the log comes from its own REST audit fetch).
39. Library gap: `Button` has no `variant="info"` (solid info-blue), so the comment reply button uses a `secondary`
    with a class override.
40. Library gaps (from the 2.349.0 application): a borderless `Disclosure` (`variant="plain"`) for list-row toggles,
    and `Button variant="link"` for text-link actions.
41. ~~Library gap: `FormField.hint` string-only~~ — closed in ui-components 2.351.0 (`8a71c841`): `ReactNode` hint +
    `hintTestId`.
45. ~~Library gaps the week's migrations hand-rolled around~~ — CLOSED. Shipped as ui-components 2.352.0
    (`73b95a49`) and 2.353.0 (`a5433198`, dist/index.js `6a5eb678…`), and the host re-pinned onto 2.353.0 and
    adopted them (`a5953d07` … `e80e58a1`, `tsc -b --force` clean, `npx vitest run` green, live check
    `PROBLEMS []`):
    - `TaskItemRow` — status/priority pills onto `Select variant="pill" tone`, which also retired the file's
      last inline style (a background-image data-URI chevron); assignee badge onto `Avatar autoContrast`
      + `showTitle={false}` (`3d23a7fe`).
    - `TasksReaderRenderer` — the round tone toggle onto `Checkbox shape="round" tone`, so it is a real
      `<input type="checkbox">` again (focus, space-to-toggle, labels); assignee onto `Avatar autoContrast`
      (`c9e64287`).
    - `ApprovalConfig` — approver chips onto `Chip onRemove`/`removeLabel`/`removeTestId`; "If timeout" onto
      `SectionLabel case="sentence"` (`15470c16`).
    - `PipelineRunReplayPage` — `Tabs data-testid="run-replay-tabs"` on the tablist (the wrapper `Stack` that
      existed only to carry that id is gone); the deck/meeting/agenda cards moved out of the run-level
      `RunArtifactCards` section and into `StepTree renderStepDetail(step, stepId)`, so each card sits in the
      row of the step that made it (the module is now `RunArtifactStepCard`); the deck/meeting/agenda node
      faces onto `useRetryFromStepIfWired`, so a failed node no longer draws a Retry pill backed by a no-op
      (`04079934`).
    - `ChecklistReaderRenderer` — `ProgressBar completeTone="success"` + `valueLabel`, which replaced the
      hand-written done-count/percent row; "No items." onto `EmptyState density="compact"` (`052f3353`).
    - `FileUploadEditorRenderer` — the `<label>` + hidden input onto `FileUploadDrop inputTestId`, keeping
      `newSectionTypes.test.tsx` green and gaining drag-and-drop (`5df06344`).
    - `ShortcutsHelp` — the local overlay onto the library's with `sections`; all that remains in the host
      file is this app's own bindings (`6d8d6586`).
    - `MyMentionsPanel` / `DocumentChatPanel` — the docked branches onto `Drawer docked` (`c62875df`).
    - `DeckOutputCard` — `PresentationView maxSlideWidth={720}`, so the slide frame stops letterboxing in a
      wide run card (`e80e58a1`).
    - `components/ui/Panel.tsx` — **deleted** (`b9c610ef`). It stayed this long because its FLOATING form is a
      portalled fixed panel with deliberately no backdrop, no focus trap and no `role="dialog"`, and both
      consumers' bodies already open with their own header. 2.354.0 closed every one of those: the `hasHeader`
      guard now covers the floating branch too, `closeLabel` keeps this app's `aria-label="Close panel"`, and
      `modal`/`trapFocus`/`backdrop` drop dialog semantics, the trap and the dimmed layer. One gap was found in
      the host and fixed upstream FIRST, as 2.354.1 (`0adbf9ed`): `backdrop={false}` still left a `fixed
      inset-0` wrapper eating every click meant for the page behind a non-modal side panel, which the local
      Panel — a strip only as wide as itself — never did. The wrapper is `pointer-events-none` there now.
    - `components/ActivityPanel.tsx` — **deleted** (`6a9e5549`). 2.354.0 rebuilt the library's on the same
      `Card`/`LoadingState`/`ErrorState`/`EmptyState`/`StatusDot` the host copy had grown, so adopting it is no
      longer a step backward, and it toasts on a hydrate failure like the host's did. `baseUrl` (from
      `utils/platformApi`) is what makes hydration actually happen — verified live: the panel on `/previews`
      requests `http://localhost:13001/api/activity?limit=20` and renders real rows. No `onError`: the library's
      toast already goes through this app's ToastProvider (a re-export, mounted once in App.tsx), so a second
      would only say it twice.
    Previously not adopted, now closed:
    - `components/shared/UserPicker.tsx` — **deleted** (`acebe49a`). 2.356.0 added the `presenceUsers`/
      `idToken`/`searchUsers`/`baseUrl` props the library component needed (see item 29); `ApprovalConfig.tsx`
      imports the library `UserPicker` directly now.
    - `WorkGraphPanel` needed no change: it renders `WorkGraph`, which routes to `WorkActivityGraph`, which
      already supplies `onViewAsList` to the canvas — the unreadable-zoom hint is wired inside the library.
47. Deck/meeting/agenda were first-class on the server and invisible in the editor: `nodes/index.ts` had no rows for
    them, so `rfTypeFor` mapped all three onto `ServerStepNode` — a bare kind string on the canvas, "kind + retries"
    in the config rail, and raw JSON as the only record of what a run produced. Closed (`683528fc`, `f6ca6219`,
    `13558b9b`, `aed0bc00`): node data + step-output types mirroring the handlers (the brief drifts — it says `pptxBytes` for
    `pptxSizeBytes` and names the kinds `meeting`/`agenda`, not `meeting:create`/`agenda:write`), config panels with
    the real fallback-path pills, local `BaseNode` faces, and a "What this run produced" section on the replay page:
    the deck card is `PresentationView` + `useSlidePreviews` (real SVGs, `‹ n of 4 ›`, revision chip, Download .pptx),
    the meeting card carries "Time proposed" + "No calendar", the agenda card flags `written: 'row-only'`. Verified
    live on run `4ff03bd4`. Two gaps left: `agenda:write` emits `itemCount` but not `items[]`, so the excerpt reads the
    node's pinned agenda; and no route opens a room by slug, so the meeting card draws no button.
46. Live browser pass on the presentation route (loop 72b7b81c, ~04:45, run as frank = viewer): the read-only view,
    revision toggle and `.pptx` download (v2, 127,912 bytes) work; the artifact cards show real slide thumbnails and
    revision chips. Real findings: (a) `/social/recordings` crashes (`reading 'length'` inside ui-components' video
    bundle on the host's minimal `RecordingListItem`) — host mapping fix + library default in flight; (b) the artifact
    card's open-in-new landed on `/documents?as=connor` instead of `/documents/<id>` — fix in flight; (c) ←/→ does not
    change slides in `PresentationView` — 2.352.0 item. The "no edit form" result was the viewer role, not a bug. Second
    pass as connor (~05:05): the editor loads with rail, preview, form, revision tabs; a bullet edit re-renders the
    preview (`POST /api/deck/preview` 200); Save as v4 persists (`GET …/v4/spec` carries the edit; the first attempt was
    lost to another agent navigating the shared tab); `.pptx` v4 downloads (127,926 bytes); the sources picker adds
    "Release plan" and the Sources slide updates; ←/→ works inside the editor; "Open in presentation view" round-trips.
    Two new findings: (d) `Yjs was already imported` on every load (two module instances under Vite) and (e)
    `GET /api/recordings` lists nothing for connor although the seeded planning recording exists (the fixture route
    finds it), so the picker cannot offer a transcript — both being fixed. `1164f1d0` closed (a) on the host: the crash
    was ui-components' `TranscriptPanel` hashing `segment.speakerId.length` for its colour dot on a segment without a
    `speakerId`; the host backfills from `speakerLabel` (+ a regression test), and the library helper is being made
    tolerant in 2.352.0. The same commit makes `view-document` drilldowns refuse a path without a document id and carry
    the tab's `?as=`. Root cause of (b) found and closed in platform-api `f2842a3`: the exchange adapter
    (`work-graph/runtime.ts` ~584) split a `change` node's `documentId:revisionId` on the last colon without guarding
    the empty-prefix case and answered `allow` + `/documents/`, which the host's document route collapsed to the
    explorer; it now denies (honest 404 → toast). Today's rows resolve correctly — the bug needs a stale `change` node
    whose resourceId lost its document prefix. Test added. The save live-restarted the platform pod (~08:59).
    (e) closed by `f20b5653`: the editor's source search only ever queried documents; it now merges `useDeckRecordings`
    (the recording lists under its participants' names — the seed's "Planning sync" label lives only on the work-graph
    node). (d) could not be reproduced after a clean Vite restart: `vite.config.ts` already dedupes `yjs`/`y-protocols`
    /`lib0` and pre-bundles them; one `yjs.js` request per load, no warning — treated as a stale `.vite` cache.
    (f) Canvas capacity (05:50): the pane live check's meeting/artifact/agent clicks time out because the library's
    `WorkActivityCanvas` clamps `fitView` to its 0.4 zoom floor — with today's ~9 parallel efforts the fit cannot fit, so
    top cards sit outside the viewport and "Fit graph" changes nothing (measured bboxes before/after). Not a host bug:
    the canvas already refits on resize. 2.352.0 item 13: fit ignores the floor (floor applies to user zoom only) and
    the accessible-list affordance surfaces when the fitted zoom is unreadable. The check now presses Fit graph before
    each click (`70eb2b3e`); until the library lands, only the terminal pane click succeeds and `PROBLEMS []` holds.
48. ~~Reader/Review never reached the per-section-type read renderers~~ — closed (`2c51bb02`). The premise was
    half wrong: Reader/Review are host-authored pages, not the library's composites; the gap was that
    `ReaderSectionCard` and `ReviewMode` always rendered the Y.js fragment through a raw editor and never called
    `getRenderer(type, 'reader'|'ack')` although the registry had those variants. They do now (fallback unchanged
    for plain rich text); verified live on the audit document in `?mode=reader`.
51. User, 2026-09-22 ~07:05 (three asks): (a) "cards are broken" — an own message's card (`/doc` suggestion,
    failed `/deck`) collapses to a ~40 px strip; cause: ui-components `MessageRow` puts own-message content in a
    shrink-to-fit bubble and `AgentRunCard` is a `@container` (`container-type: inline-size` → intrinsic width 0);
    fix = `MessageRow contentLayout='block'` passed by `ChatPanel` for card bodies, in 2.357.0. (b) "i only want the
    chat box to have that background btw. not the whole chat pane" — `ChatColumnBackdrop` moves from around the whole
    `ChatPanel` to around the composer only (host). (c) "there's supposed to be a max number of node activity graphs
    to show — a filter, default of two" — a "Show N activities" control in the Active Now header with the canvas
    rendering only the N newest parallel efforts (default 2, persisted in the panel URL), library `maxEfforts` +
    header control (2.358.0) then host wiring. Also from the same screenshot: a `/deck --preview` run through the
    recording picker posted a visible message and created a document titled "Frank Davis · Sep 22, 08" — the title
    was cut at the colon and `--preview` lost; parser + picker fix in flight. Verification agent's account (07:40):
    the picker inserts the recording's LABEL as draft text, not `--from transcript`, so a pick alone was dropped —
    `4f5affde` treats a picked id that matches an available recording as the transcript source (16 tests). Its sends:
    one visible failed `/deck Frank Davis · Sep 22, 08:30 AM` in the Frank DM (join timeout) that created the empty
    presentation `6a059926-ffe8-420e-b359-cf2da56ea237`; and `audit-skill-070534` (`244e561b-285a-4bff-8fba-b2c1230620ed`)
    through the New-document modal — both safe to delete, nothing deleted. Second defect it surfaced: platform's
    `/deck` registration declares `requires: { document: true }` and the registry checks it before `start()`, so
    `--preview` through the real command path always answers "/deck needs documentId" — only `buildDeckPreviewCard`
    unit tests covered preview. Handed to the parser-fix agent with the request for a `runChatCommand`-level test.
    Closed 08:05: `15e110b4` (frontend) + platform `2a8a79d` — `deckTitleFrom` split the title on any colon (so
    "08:30 AM" lost its minutes), now only on an em/en dash; the recording picker inserts `--from recording:<id>`
    instead of the display label, and both parsers read the id from the text; the platform `/deck` document
    requirement moved into `prepare` conditioned on `!preview`, with two `runChatCommand` end-to-end regressions
    (20 frontend + 18 platform tests green). The two stray documents above are still present, awaiting the user's call.
    (a) SHIPPED and verified live at 11:20 on the 2.357.0 pin (`b9d9943f`): in the connor→frank DM the own-message
    card bodies now measure **576 px** (the `w-full max-w-[36rem]` span) — "Sprint review" doc card, the `/doc`
    suggestion `AgentRunCard` and the failed 06:58 `/deck` card — against **18 px** for the two agent cards and
    269 px for the doc card when the pre-fix `max-w-[85%]` shrink-to-fit bubble is re-applied in the page. Plain
    own-message text bubbles are untouched (344 px / 306 px, still inline), and frank's view of the same three
    cards is unchanged at 1321 px full width, left-aligned. Console clean; `npm run typecheck` and 896 tests green.
    (c) SHIPPED and verified live at 11:55 on the 2.358.0 pin (`c4ab2b21`, host): the panel opens on the newest two
    of Connor's eight parallel efforts — header "Show 2 of 8 activities", footer "Showing 2 of 8 parallel
    activities · Newest work first", no `panel.max` in the URL. Picking 5 writes `panel.max=5` ("Showing 5 of 8");
    picking "All 8 activities" writes `panel.max=0`, the footer drops the cap clause ("8 parallel activities") and
    the canvas falls back to the renderer's own readability banner — which is exactly the state the default of two
    exists to avoid. A reload of either URL comes back on the same cap. The cap is the panel's, not the renderer's:
    the host draws this header itself, so it passes `effortCount`/`onMaxEffortsChange` there and hands the canvas
    the same value controlled; the standalone route carries it unprefixed as `max=<n>`; an unusable value reads as
    the default rather than refusing the link. Console clean (`error|fail`: none); `npm run typecheck` and 603
    tests across `src/chat`, `src/work-graph`, `src/components/social` and `src/pages` green, 10 of them new.
52. Deck-path audit (standing loop, 2026-09-22 ~20:00, all four steps green after fixes). (1) Run view: run
    `4ff03bd4` replay as frank — the `deck:s4` row shows the deck card (718 px slide img, `Slide 1 of 4` → `2 of 4`,
    v1 / 4 slides / 70 KB chips), Open presentation → `/documents/fc5006ee-…`, Download .pptx 200 (71,924 bytes,
    `Create-presentation-deck-v1.pptx`, intercepted, nothing saved). Active Now Sprint review pane as frank: real slide
    1 of 8, pager, revision chips v1–v4 + "v5 · Generating", Open presentation → `?revision=v2&anchor=release-risks`.
    Finding fixed: the card said the displaced-document line twice (host line + the handler's notice) — `7cafa234`
    drops the repeat. (2) Skill: nothing discoverable existed for agents; `.claude/skills/deck-preview/SKILL.md`
    (`7cafa234`, force-added like `commands/`) documents fixture → preview → save with seed ids, dev auth and the
    labelling rules. `POST /api/chat/commands/deck/run` was verified by curl only after reading that `/deck` is
    `postCard:false` and a preview returns from `start` (nothing posted): `--from recording:<id> Frank Davis · Sep 22,
    08:30 AM --preview` → `deck-preview`, `persisted:false`, 6 slides, colon title intact. It exposed a platform defect:
    transcript material was titled with the wire lobby id, so `dm:dev-connor:dev-frank` was a slide title, the deck
    subtitle and the citation — platform `f100e61` names it from participants ("Call with Connor Hoehn & Frank
    Davis"), plus a `runChatCommand` regression for the picker path asserting no channel post (38 jest tests green;
    verified live after the reload). The model path was falling back on stale creds; `tilt trigger
    claude-creds-extract` restored `source:'model'`. (3) Presentation type as connor: New document → Presentation →
    From a transcript created **`audit-deck-2355` (`6cdfcbaf-95f6-4205-933a-b0a98f497ea1`, safe to delete)** with 5
    real slides (drafted before the platform fix, so its v1 still carries the lobby id); subtitle edit → Save as v2
    201 → slide SVGs 200 → Download .pptx 200 (`audit-deck-2355-v2.pptx`) → presentation view shows the edit, ←/→
    pages. Editor is `PresentationEditor` with every prop wired, no bare controls. Finding fixed: 18 of 19
    presentations showed an empty icon slot in the Documents list (icon is per-process gateway state; platform rows
    never had one) — `7cafa234` defaults it from the type; live 19/19 📊, "v2 · 6 slides" chip present. Open: the
    sources picker lists the deck itself as a candidate source; `?as=` drops from the URL after create (identity
    held by the session); the preview card cache is keyed by requester, so two concurrent previews by one person
    could swap cards. `npm run typecheck` clean; 1,088 frontend tests green.
53. Pane loop pass, 2026-09-22 ~19:50–20:15 (as frank, own tab). **Found first:** the panel read "Shared work is
    unavailable": `GET …/people/dev-connor/graph` 404 `WORK_GRAPH_UNAVAILABLE` because the seed's sharing grant expires
    after 8 h (`seed-active-now-scenario.mjs` ~739). Data, not code; re-running the seed restores it. Every loop pass more
    than 8 h after the last seed will hit this. **Clicked every card** in the two default efforts (7) and then All
    (14 across 9 efforts): every one opens a pane. Real defects, fixed:
    - Revisions read `v3 v4 v1 v2 v5 · Generating`, "v2 is available" with v4 on the row, and "First draft · 04:23"
      (v3's time). Cause: the artifact merge in platform `work-graph/activity.ts` dated v1/v2 by the projected change
      nodes (the seed's 09:27/09:31 events) while the document row wrote them at 01:07 and v3/v4 at 04:23. Sorting by
      version number was ruled out because the v2 contract (`validationV2.ts:80`) requires non-decreasing `createdAt`.
      The row's own `createdAt` now wins when both records hold a revision — platform `a774cb0` (+1 route test). Now
      `v1 v2 v3 v4 v5 · Generating`, "v4 is available", "Inspect available v4", "First draft · 01:07".
    - Panes whose body disagreed with the card (host `panes.ts`, `924ad1f0`, +8 tests): stopped loop steps said
      "Shared work context" / "Shared with you"; they now say "<step> stopped · Not run — Read the conversation failed
      first" (the failure no other failure depends on, so the loop run that failed *because of* the step isn't
      blamed), subtitle "Stopped", Inspect run. Project documents showed only a placeholder; it now banners
      "Release plan · rev 6 · 09:08" and offers **Open document**. WORK-144 printed its description twice. `#general`
      gains **Open conversation** (join-conversation). All verified live.
    Actions checked: Open larger preview (v4 slide, 1280 px), Reference in chat (chip added, then removed, nothing
    sent), Open presentation → `/documents/<deck>?revision=v4&anchor=title-slide`, Download .pptx endpoint as frank 200
    127,926 bytes (checked in memory, no file saved), Open document → `/documents/active-now-…-release-plan`, Open
    conversation → `/social/chat/c/general`. `active-now-live-check.mjs`: `PROBLEMS []`; tab console: no errors.
    **Library slice:** of the ten `useIdentityContext()` hooks none backs a component the host renders, so none was
    converted. The two `VITE_*` hooks the host does use were full host copies (`hooks/useRooms.ts`,
    `hooks/useApiHealth.ts`) because the library ones never fetched. ui-components **2.359.0** (`995fe5c1`) gives both a
    `baseUrl` option, else `getApiBaseUrl()`, and absorbs the host copies' fixes (room:<slug> channelId, create calls
    returning the room, optional toast, empty-id join guard, v2 `/health` shape, poll on return). Host `e0df7f49`
    re-pins and turns both files into thin wrappers passing `PLATFORM_API_URL`. Verified live on `/dashboard`
    (`/health` 200, six rooms). **Metrics:** 22 real `style=` outside tests, all the `--custom-prop` form; bare
    `<button>/<input>/<select>/<textarea>/<style>` 0/0/0/0/0; `components/shared/` holds no hand-rolled UI (an
    IconPicker re-export + data, this app's ShortcutsHelp bindings, two text helpers). **Left open:** (a) the Release
    plan's CRDT holds the "Load Demo Document" sample ("Q2 Sprint Planning", owner uuid), so Open document lands on the
    right id with the wrong body. Someone loaded the demo into the seeded doc earlier; overwriting it is destructive,
    so it waits for the user's call. (b) Three "Pipeline run" cards still carry their stored uuid-prefixed errors (old
    rows, item 50). (c) The transcript card reads "Transcript · from 09:02" above lines stamped 08:42–08:53 (ready
    time vs. spoken time; wording only). (d) In a background tab, React Flow never measures its nodes, so they stay
    `visibility: hidden` and real clicks fall through to the pane. Drive clicks through the handlers or keep the tab
    focused; this is not a product bug.
54. ~~Item 52's three open presentation-path defects~~ — closed 2026-09-22 ~20:30. (1) **Sources picker offered the
    deck itself.** Sources are what `/api/deck/fixture` drafts from (a document body or a transcript); a presentation
    has no body, so no presentation is a useful source, least of all the one being edited. Host `95caeba5`:
    `presentationSourceCandidates` (`useCreatePresentation.ts`) drops the current id and every `presentation` row
    BEFORE the 8-row cap (decks were crowding real candidates out), and the editor's own merge of prior citations
    drops self too. Live as connor in `audit-deck-2355`: searching "deck" answers "Nothing matches that" (was 10
    decks); in the new deck, "audit" lists only Audit Renderers / audit-renderers, none of the four audit decks.
    (2) **`?as=` dropped after create.** Both create sites (`App.tsx` list route, `AppLayout.tsx`) now open through
    `presentationOpenPath(id, location.search)`, carrying `as` the way `workGraphDrilldownPath`/`asIdentitySuffix`
    do. Live: New document → Presentation → Blank created **`audit-as-carry`
    (`827fc952-670f-427a-b601-337cdc00cd48`, safe to delete)** and landed on
    `/documents/827fc952-…?type=presentation&as=connor`, editor open as connor. +5 vitest cases (18 in the file).
    (3) **Concurrent `/deck --preview` could swap cards.** `start` handed its card to `card()` through a module map
    keyed by `requestedBy`; with an `await` between them a second preview's `start` overwrote the first's entry.
    Platform `01c9482`: the registry passes `card(input, { runId })` for the invocation, and `/deck` keys the hand-off
    by its own `deck-preview:<uuid>`. The frontend needed nothing — each `/deck` dispatch reads its own HTTP
    response. Regression: two previews by one person through `runChatCommand`, both completion orders, each card's
    `title`/`spec.title`/`recordingId`/`transcriptIds` match its own input — failed 2/2 before the fix, 170 chat jest
    tests green after. `npm run typecheck` clean; 730 frontend tests green (doc-editor, chat, app). **Left open:** the
    documents-list row open (`onOpenDocument`) and `onOpenHistory`/`onJumpToUser` in `App.tsx` still drop `?as=`
    (same pattern, not the create path); a blank deck's preview frame shows "This deck could not be rendered" until
    a source is cited (the warning banner above it already says why).
55. ~~Item 54's leftovers + item 53(c)~~ — closed 2026-09-22 ~20:40. (1) **`?as=` dropped from most in-app links.**
    One helper now: `frontend/src/utils/devIdentityLink.ts` — `carryDevIdentity(path, search)` (keeps the path's
    query/fragment, never overrides an `as` already there, never invents one), `useCarryDevIdentity()` (router-tolerant),
    and `useNavigateWithIdentity()` (string destinations carry it; object destinations and deltas pass through).
    `presentationOpenPath`, `asIdentitySuffix` and `useNavigateOptional` delegate to it. Wired into the documents list
    (`onOpenDocument`, `onOpenHistory`, `onJumpToUser`), the explorer tree and its views, the new-document open, the
    sidebar/nav links, inbox, the chat side document, the Messages page, and every pipelines/rooms/contacts page that
    navigated by string (20 files swapped `useNavigate` for the hook). Host `51e6b7b7`, +9 vitest cases. Live as connor:
    list row → `/documents/827fc952-…?type=presentation&as=connor`; History → `…6cdfcbaf-…?history=1&as=connor`;
    explorer tree → `…sprint-review?type=presentation&as=connor`; top nav → `/pipelines?as=connor`. Jump-to-user was
    not clicked live (needs a second person present in a doc); it uses the same call. (2) **Blank deck said "could not
    be rendered".** The string lives in ui-components `PresentationEditor`, so the fix is there: 2.360.0 (`a1bd95f8`)
    no longer sends an uncited spec for a render (`/api/deck/preview` rejects the whole spec while any slide cites
    nothing) and shows an `EmptyState` — "Add a source to preview this slide" on an uncited slide, "The preview waits
    for every slide's source" on a cited one with no image; a stale error/loading from an earlier spec is not shown.
    +2 library tests; host re-pinned in `51e6b7b7` (bytes verified, dev server restarted). Live in `audit-as-carry`:
    the stage reads "Add a source to preview this slide". (3) **"Transcript · from 09:02" above lines 08:42–08:53.**
    The time was the transcript node's own `startedAt` — its transcript-ready event (the seed's 09:02) — used by host
    `panes.ts` because the platform's transcript line ("Planning sync · 08:30–09:00") didn't *lead* with the range the
    banner looked for. Host fix, same commit: `nodeTimeRange` for transcript/meeting nodes takes the authorized span
    wherever the line says it, else first–last spoken segment, else the node time; used by the banner, the derived pane
    line and reference rows (a run's Sources row no longer says "from 09:02" either). +3 tests. Live as frank: the
    Transcript pane reads "Transcript ready · Transcript · 08:30–09:00" above 08:42/08:47/08:53; no "from 09:02" on
    the Generate-presentation pane; no console errors. No platform change needed. `npx tsc -b --force` clean;
    3,640 frontend tests green; nothing created (no new ids). **Left open:** none from this pass.
56. User, 2026-09-22 ~20:45: "add the agent chat text box input things for the power point editor … it should not be
    a huge form" — shipped ~21:05. **Platform** `d23a520`: `POST /api/deck/revise {spec, instruction, slideId?,
    sources?:[{kind,id}]}` → `{spec, summary, changedSlideIds, warnings, source:'model'}` (`src/deck/deckRevise.ts`).
    Same light-model path as the fixture (`askModel`), grounded in the real text of the deck's cited sources plus any
    named (a transcript saved as a `document` source — every pre-kind revision — is resolved to its recording by a
    `transcriptId` scan), output held to `validateDeckSpec` and to citing only what it was given; a slide-scoped edit
    keeps the slide id. No offline fallback: model down/timeout → 503, unusable edit → 502, both with `reason` and
    no spec. The input spec may be uncited (a blank deck), nothing else. +16 jest cases. **Library** 2.361.0
    `66723d6d` + 2.361.1 `6c52b764`: `PresentationEditor` `onInstruct`/`instructHints`/`onUndoInstruct`. With it,
    the chat's `RichChatComposer` (new `fixedMode="agent"`: console backdrop, no mode tabs, no `/agent` prefix) sits
    under the stage with a This slide / Whole deck scope, suggestion chips, an "Agent is editing slide N…" process
    line and Send off while busy, the summary on one line with Undo, and "Edited by agent" on the changed rail rows;
    the 462-line `SlideForm` folds into a collapsed "Edit slide details" `Disclosure`; sources stay out of the fold as
    a compact chip row with "+ Add source"; title/subtitle/theme are one line (new `InlineEditableText`, pill
    `Select`). The composer is `React.lazy` (mention peers stay optional; packaging test updated). Found and fixed on
    the way: `RichChatComposer` crashed ("reading 'nodes'") whenever it was revealed from a Suspense boundary. Without
    `onInstruct` the editor is unchanged. +22 library tests, full suite green. **Host** `041af07e`: page wires
    `onInstruct` → revise, applies via `setSpec`, one-step Undo (dropped by any hand edit); +7 vitest cases; pin
    verified by shasum, Vite restarted via Tilt and the served chunk curled. **Live** as connor on `audit-deck-2355`:
    slide 2 "make this slide's title shorter and add one bullet about release risks" → title "Transcript", new bullet
    "Release risks must be identified before noon.", rail marked; deck-wide "remove the [deck-fixture] prefix…" →
    deck + cover title changed, stage jumped to the cover; details disclosure closed by default and opens; saved as v3
    (read back via `…/revisions/v3/spec`); no console errors. **Left open:** the model's new bullet paraphrases
    Connor's line rather than adding new information (grounded, but thin); Undo is page state only (lost on reload).
57. Deck-path audit, 2026-09-22 ~21:05–21:35 (hourly loop; item 56 follow-up). (1) **Sources chip read
    `dm:dev-connor:dev-frank`.** The chip is the spec's own citation title, and decks drafted before `f100e61` stored
    the lobby id there — every revision saved since copied it forward (v1–v3 of `audit-deck-2355`). Stored revisions
    are not rewritten; platform `7776336` renames a wire-titled citation from its recording where a spec is handed to
    an editor: `GET …/revisions/:rev/spec` (spec + source list) and `/api/deck/revise` (`src/deck/citationTitles.ts`,
    lookup only when a title is wire-shaped, cached per process; `changedSlides` ignores citation titles so the rename
    doesn't mark every slide edited). Host `83b82cf5`: picker options lead with the spec's citations, so the revision
    list's stale title never shows. Live: chip "Call with Connor Hoehn & Frank Davis"; saved v4 → row sources, the
    Sources slide SVG and the .pptx all carry the human title. Other surfaces checked: the run-view deck card and
    PresentationView show only rendered SVGs (fixed from the next save on); `/deck --preview` card has no raw id.
    (2) **Agent composer, two instructions on `audit-deck-2355`.** Slide 2 "add one bullet naming who owns the gateway
    rollback…" → a bullet that only recombined two quotes already on the slide (the transcript is three lines and the
    slide quotes all three — nothing new exists to add). Revise prompt now requires added lines to carry information
    the deck doesn't state and forbids rewordings; `restatedBullets()` appends a warning when one slips through —
    it fired on that bullet. Undo restored the slide. Deck-wide "replace the What this is slide with a Decisions and
    owners slide" → grounded two-line slide (Connor: risks before noon; Frank: rollback), old fixture self-description
    removed, rail marked; saved as **v4** (201). Then a new deck exposed worse: the transcript draft invented
    "Rollback procedures documented and tested" / "Owner on-call during release window" (the fixture prompt demanded
    6–10 slides from three lines), and "name the owner of each" put Frank on both while its own summary said the
    material named no owner. Platform `a6558ab`: short source → short deck, no padding with steps/dates/numbers/owners;
    both prompts forbid tying a person to a line the material doesn't. After reload the same instruction answered
    "only names Frank … does not specify owners for the other two" and left them unowned; a preview-only redraft of
    the same recording has 4 slides and no invented lines. `22f9644`: "Tighten the bullets" was flagged as a repeat —
    the warning now compares only with lines the edit kept. (3) **Undo across reload — decided no.** An unsaved
    agent edit is itself page state, so an Undo that survived a reload would undo something that no longer exists; the
    saved revision is the durable baseline and older revisions stay one tab away. What *did* lose edits was a real bug:
    the edit offer came from the gateway documents list, which `useDocuments` empties on every reconnect, so a platform
    restart unmounted the editor and remounted it on the saved revision (unsaved edit + Undo gone; seen twice). Host
    `22e5f01e`: `useStickyEditOffer`/`nextEditOffer` keep the offer while the list doesn't name the document (+2 tests;
    reconnect not re-driven live). (4) **Re-verified:** run `4ff03bd4` replay as frank — deck card 1280 px slide,
    `Slide 1 of 4` → `2 of 4`, v1 · 4 slides · 70 KB, Open presentation → `/documents/fc5006ee-…?as=frank`, .pptx
    endpoint 200 (71,924 B, curl — not clicked, nothing saved). Active Now Sprint review pane as frank: v1–v4 +
    "v5 generating", slide 1 of 8 (1280 px), Open presentation (clicked via the node handler — item 53(d)). `/deck
    --preview --from recording:…` via `POST /api/chat/commands/deck/run` `clientPostsCard:true`: `deck-preview`,
    `persisted:false`, no raw id, nothing posted. New document → Presentation → From a transcript → created
    **`audit-deck-2115` (`598b54ca-6aeb-452c-853a-d0eb0bc813b9`, safe to delete)** v1 (model, 4 slides) → agent edits →
    Save as v2 (201, 5 SVGs) → presentation view shows the edit, next/→ pages to 3 of 5; no console errors. Screenshot:
    `scratchpad/deck-editor-audit.png` (4f64f531 session). Tests: platform deck 124 + revisions route 18 + chat 170
    jest green; frontend doc-editor 589 + app 7 vitest green; `npm run typecheck` clean. **Left open:** `audit-deck-2115`
    v1/v2 still carry the two invented bullets (drafted before `a6558ab`; left as audit evidence); the agent summary is
    one truncated line, so a warning appended to it is cut off on narrow stages (library `PresentationEditor`); a
    slide-scoped title edit on the cover leaves the footer's deck title unchanged (expected, but reads odd); the
    restatement warning also fires on a deliberate recap slide (it is advisory).
58. Pane loop pass under LIVE updates, 2026-09-22 ~21:20–22:05 (as frank; first pass since `560b5002` let the
    stream open). Panes were driven from a focused headless page (the Chrome tab is backgrounded, item 53(d)). Static
    pass: all 7 cards at the 2-activity default and all 14 at All open a pane with real content, and chips agree with
    bodies. **Live finding (the real defect):** every live change blanked the canvas. The open pane closed, the
    cards and efforts dropped to 0 for ~0.5–1 s, and the viewport re-fit on remount (`translate(40.35,24)
    scale(0.528)` → `(35.05,24) scale(0.548)`). The only stream frame for any change was
    `invalidate/policy-changed`. Cause, traced with a probe against `/internal/work-graph/{authorize,replay}`: for a
    non-UTC day, platform `replayGatewayWorkGraph` answers every watermark advance with `complete:false` (by design,
    since a composite watermark can't be delta-encoded). The policy revision did not move. The gateway's `openLive`
    reported that as `policy-changed`, and `useWorkGraph` treats every refetch as "start from empty". Fixed at both
    layers:
    - Gateway `b65f7f13`: an incomplete replay becomes a new `reset` live event, sent as
      `reset-required/replay-unavailable`. Access changes still invalidate. +2 jest tests (79 green).
    - realtime-modules **0.79.1** (`4070fa66`): on a server `reset-required` for `gap`/`replay-unavailable`, the last
      authorized graph stays on screen until the refetched snapshot lands. A failed refetch still clears it.
      `scope-changed`, invalidations, malformed frames and socket closes are unchanged. +3 tests; the keep-visible one
      fails on the old hook. Host pin `dbbed1dc` (useWorkGraph.js shasum `ddcacb80…` = library build; Tilt restart;
      served chunk curled).
    **Verified live after the fix:** the Cloud terminal pane was open and its activity was re-observed via a single
    signed ingest (no grant change, restored afterwards). The frame is now `reset-required`. Within ~2.5 s the pane
    and the card both read "Coverage report ready" without a reload. Selection and URL were kept, the transform was
    unchanged, there was no blank frame, and there were still 2 efforts (the `panel.max` cap held). Re-running the seed
    still blanks once. That is correct: it PATCHes the sharing grant, which is a real policy change.
    **Also fixed:** (a) every DM open drew two gateway errors, `{"service":"reaction","code":"SERVICE_INTERNAL_ERROR",
    "message":"Channel name is required"}`, because `useReactions('')` subscribed while the channel resolved.
    realtime-modules **0.79.2** (`e49c5313`) sends no frame for an empty channel (+1 test, fails before). Host pin
    `d63ba397` (useReactions.js `7289623b…`). WS errors after: `[]`. (b) `#general`'s card read "from 22:19" while its
    pane said "Shared work context". Host `8d215817`: the fallback banner is "Shared with you · from 22:19" (+1 test,
    verified live). (c) The recurring `computeSession.test.tsx` flake was a real 10 ms `setInterval` racing React's
    first render under load. `954a1d2c` steps a fake clock and asserts the poll count; it passed 10/10 alongside a
    loaded full suite (3,649 tests). **Metrics:** 22 `style=` outside tests, all the `--custom-prop` form; bare
    `<button>/<input>/<select>/<textarea>/<style>` 0/0/0/0/0. The newest host code has no hand-rolled UI:
    PresentationEditorPage renders only library components + `Banner`, `devIdentityLink` is a util, and the
    work-graph panel's three `div`s are Tailwind layout wrappers. **PROBLEMS:** platform :13001 restarts every ~40 s
    during this pass (another agent's platform edits under `live_update`). Panels reload through
    `source-authorization-unavailable` then, and previews fail `net::ERR_CONNECTION_REFUSED`. Each load logs one
    `WebSocket connection to 'ws://localhost:18080/?sessionToken=…' failed` (the first of two sockets closing early,
    dev double-mount). `GET /api/pipelines/approvals` 500 once during a restart. **Left open:** the 06:58 `/deck` run's
    "Read the conversation" step failed with "the chat service did not confirm the join of chat:dm:dev-connor:dev-frank
    within 4000ms" (a real run; its three stopped steps are named correctly). The three old uuid "Pipeline run" rows
    (item 50). NFR row 5 (push-driven stream) is in flight in the working tree by the NFR loop. With it, the
    reset-required path above is what each pushed change will ride.
59. Deck card + edit-run audit, 2026-09-22 ~23:00–23:20 (hourly loop, narrow scope while others edit the deck editor;
    as frank). (1) **chat-agent-loop deck card — pass:** run `4ff03bd4` replay, `deck:s4` row: `v1`, 4 slides, pager
    `Slide 1 of 4` → `2 of 4`, slide img loaded, Open presentation, Download .pptx via fetch 200
    (`application/vnd.openxmlformats…`, anchor intercepted, nothing saved). **Composer-edit runs had no card — fixed
    (`2bf15218`):** `/pipelines/deck-revise/runs/<id>` showed only JSON for the `write` step; it now renders
    `DeckRevisionOutputCard` through the existing `renderStepDetail` → `RunArtifactStepCard` path: "v7 written",
    "from v6", "1 slide changed of 6", the model summary + warnings, only the changed slides (PresentationView +
    useSlidePreviews), Download .pptx (v7 file 200, 112,183 B) and Open presentation (→ `/documents/6cdfcbaf…?as=frank`).
    Found live and fixed before commit: the changed subset read "Slide 5 of 1" (PresentationView pages by `index`
    against the count) — now renumbered 1..n with the deck position in the title. Checked on runs `5a68f791` and
    `ee808930`; 12 new tests. (2) **Sprint review pane — partial:** content and chips agree (v1–v4, "v5 · Generating",
    "Generating v5 / v4 is available…", 8-slide outline, Transcript + Release plan sources, Open presentation); the
    slide preview stayed blank — the SVG blob arrives valid (927 B, decodes at 1280 px) but the lazy `<img>` never
    loads; handed to owners (F3). No deck-revise node on Connor's graph (the revise runs are on frank's deck).
    (3) **Skill:** `deck-preview/SKILL.md` now routes edits through `POST /api/deck/revise-run` → follow the run →
    read the `write` output / new head, with idempotency, conflict/rebase and failure rules; `/api/deck/revise` is
    documented as internal (draft-only preview). Round trip: fixture from the planning recording 200 in 23.3 s
    (`source:'model'`), preview 200 in 108 ms (3 slides). (4) **Data layer:** audit-deck-2355's row is 141.7 KB of
    400 KB at v7, ~20.7 KB per revision (SVG stored twice); the SVG-only 300 KB guard trips only when the item is
    ≈405 KB, so revision ~19 fails with DynamoDB's raw size error (NFR §8 re-measure; F1 for the
    `presentationDocuments.ts` owners). Environment: platform :13001 restarted several times during the pass
    (other agents' `live_update`), and a Vite dep re-optimize blanked open tabs until a hard reload.

59. Pane loop pass, 2026-09-22 ~23:00–23:55 (hourly; as frank, headless Playwright for the panes because the Chrome tab
    stays backgrounded). **Composer-edit (`deck-revise`) run and step panes now say what was edited and what was
    written.** Before: the run pane showed the raw `load: deck-revise revision-conflict: …` string, the step panes
    nothing at all. Fixed at three layers:
    - Platform `3f5023d`: run and step details read the run's own step outputs (instruction as the quoted excerpt;
      scope such as `Slide 2 “Transcript” · title`; `v6 → v7`; changed-slide count; model summary). A failure reads
      `Conflict: v6 was saved after …`. The write step now emits `pipeline:step:deck:produced`, so the revision
      it saved is projected with the run as producer. Before this there was no `produced` edge and no document
      node. The run-facts scans are paged: 114 of 122 rows fit the first 1 MB page, and runs past it had blank panes.
    - Host `0031c1ed`: every run and step offers **Open run** (the server route
      `/pipelines/deck-revise/runs/<id>`), plus **Open presentation at vN** at the revision the platform names on
      the run's work item, never the head.
    - ui-components **2.369.4** (`54471fbd`, pin `889e30c2`, `graph-1mTouvbI.js` shasum `03e10f7d…` = library,
      Tilt restart, served chunk curled): `WorkNodePane` renders the card's excerpt and lines, skipping lines
      that repeat the banner.
    Verified live on a fresh run (`de8bb7ad`, frank's own `audit-deck-check`): the pane reads "Saved v2 of
    audit-deck-check", “Make the cover title shorter”, Whole deck, v1 → v2, Work item audit-deck-check v2, and has
    [Open presentation at v2] [Open run]. The conflict run (`c1caab64`) reads "Conflict: v6 was saved after the
    one this edit started from, so nothing was changed."
    **Blank slide previews (coordinator F3), two causes, both fixed:** (a) host `0031c1ed`: the preview `<img>` was
    native `loading="lazy"` inside the pane's scroll container and the canvas transform, so it never loaded. It is
    `eager` now (the bytes are already a `blob:` URL). (b) host `6e42397d`: `useArtifactPreviews` sorted handles
    and THEN capped at 60, so a deck's card revision could be cut and sit on a skeleton, never requested. Handles
    are now capped in priority order (card revision and open slides first). Platform `b5c15e7` scopes a preview's
    activity build to its deck. Live: the Sprint review pane and its node thumbnail both show `eager`,
    `complete`, 1280 px.
    **06:58 `/deck` "Read the conversation" join timeout, root cause** (platform `20246f0`, full trace in NFR
    §13): the step joined `chat:dm:dev-connor:dev-frank` as `agent:pipeline`. The DM membership gate refused it in
    about 13 ms with `CHAT_DM_FORBIDDEN`, but the refusal frame has no channel field. The client ignored it, waited
    4000 ms, and the step retried the same way three times. This does not depend on which replica handles it (the
    gate is deterministic, and history comes from DynamoDB on every replica). The step now reads history without
    joining, as the requester, and fails at once on a refusal without retrying it. Live: 27 ms as dev-connor;
    refused in 11 ms as the pipeline.
    **Metrics:** 22 `style=` outside tests, all the `--custom-prop` form (the 23rd grep hit is a comment); bare
    `<button>/<input>/<select>/<textarea>/<style>` 0/0/0/0/0 (the two `<input>` grep hits are comments). This
    includes the new editor shell, composer and presentation host files.
    **Open:** NFR #41 (`revise-run` has no edit-ACL: frank wrote v11 on connor's deck), #42 (the pipeline's run
    card into a DM hits the same gate and is swallowed), and #43 (1.8–2.9 s per preview, from `getGraph` plus the
    capability check). Steps stuck at `waiting`/`running` are NFR #34 (owned by the NFR loop). Old runs keep no
    `produced` edge because their revisions were written before the hook.
60. Deck loop pass, 2026-09-23 ~00:00–01:30 (hourly; as connor in my own Chrome tab at 1280×720, frank in a
    second tab). **(1) WS4 verification — pass.** Revise one part → Bullet 2 sent `target {bullets, 1}` and
    only that bullet changed (v12→v13 spec diff); task strip/workbench phases, thumb `Generating…`; Open
    run → `/pipelines/deck-revise/runs/a7eb07d5…` with the `DeckRevisionOutputCard`; thumb ⋯ near the dock
    flips above it; Undo → v14 identical to v12. **Undo now survives a remount** (`8a9c95a5`): derived from the
    revision list (`producedBy` on the head + the revision before it), conditional on the agent's revision.
    A platform pod swap mid-run was survived (run resumed, v15 written once); its card over-counted changed
    slides → platform `ec52c03` (NFR #46). Dock placeholder was stuck on "slide 1" → ui-components 2.371.1
    `a064e68c`. REVIEW.md "WS4 as built" written. **(2) Presence on decks — pass (1 replica).**
    `useDeckPresence` on `doc:<id>` via rtm `usePresence({join:true})`, editors and readers; byline
    participants with jump/follow, filmstrip viewer markers (ui-components 2.371.0 `d9a6ce9b`). Found and fixed
    the per-socket presence clobber between chat and deck (rtm 0.82.0 `61a1d50d`, NFR #44). 2 replicas
    confirmed in code only (NFR #45; dev runs 1 gateway pod). **(3) NFR #42 — pass (unit only):** platform
    `971cb0e` posts a DM run card as the requester, fails in < 100 ms with the gateway reason and puts
    `cardError` on the step; not run live (would post into a real DM). **(4) Skill:** deck-preview now says
    403 for non-editors and how Undo works. Environment: :13001 wedged once (Tilt restarted per the
    runbook); other agents' platform deploys restarted the pod twice during the pass.
61. Activity-pane loop pass, 2026-09-23 ~00:10–00:50 (hourly; as frank). **Previews authorize only the deck they
    name (NFR #43, platform `cb3b782`, host `83c229d4`).** Before, each slide image re-authorized the whole day's
    graph. Now a preview runs the graph's own day pass narrowed to the named decks, the changes that edited them and
    the runs that produced them (same grants, adapters and `filterForViewer`; narrowing can drop, never allow), then
    the revision listing and `view-document` as before. `POST /api/work-graph/previews/batch` answers up to 60
    handles under one pass; the host's `useArtifactPreviews` asks 6 (the card first) then 24 per batch. Single
    previews carry a sha256 ETag and `private, max-age=86400, immutable` (304 only after re-authorizing) plus
    `Server-Timing`. `pipeline-runs` has no `runId` index, so every run lookup was a whole-table Scan, twice per
    preview; `runRowLocator` remembers the immutable runId → pipelineId key per process and reads by key after.
    Curl as frank against :13001, 45 handles serial, p50 before → after: frank's 09-22 day 274 → 90 ms, connor's
    09-22 167 → 92 ms, connor's today 151 → 68 ms. 45 handles in 3 concurrent batches: 0.28 s (was 14.6 s serial).
    Revocation: pausing connor's two shares turned the single and batch routes to 404 at once (the graph's own
    "unavailable", by design; a source that refuses `view-document` answers 403, covered in jest); resuming restored
    200. Jest: 6 new route tests + 4 locator tests (platform), 3 new vitest (host). In the headless sweep the pane
    fetched previews only through `POST …/batch` (11 requests, all 200).
    **Pane sweep (Connor's activity as frank).** The Chrome tab again did not take clicks (the tab reports 1280 CSS
    px against a 1568 px screenshot frame and clicks land off the cards), so the panes were swept headless
    (`pane-audit.mjs`). Today: 4 cards at the default and at All (2 efforts only). 2026-09-22: 7 cards at the
    default, 14 at All. Every pane has content, its chip agrees with its body, and its actions render: Sprint review
    (v1–v5, "v5 · Generating", 8-slide outline, previews loaded, Open presentation), the transcript and meeting panes
    (quotes, Ask, Open in Recordings), the step panes of the failed 06:58 `/deck` run (the failed step plus "Not run —
    Read the conversation failed first" on the three after it). PROBLEMS:
    - WORK-144 pane repeats its line: "WORK-144 Gateway · Coverage checks Gateway · Coverage checks".
    - "Pipeline run · Presentation agent · 2 tools (apply, plan)" has no status in its pane header.
    - Three old failed runs still read "<uuid>: claude exited 1…" (rows written before `a3fff22`; see item 50).
    - **NFR #34 is not fixed live** (new row 34b): a fresh `deck-revise` run (`245cf53c`, frank's
      `audit-deck-1790063881`, run row `completed`) left `Save the new revision` at `running`, and `Read the deck` has
      no node at all. The `work-graph` partition has no `load` event and no `write:completed`, so the events never
      reached the projection. Handed to the NFR loop (run persistence / pipeline bus are theirs).
    **Metrics:** 22 `style=` outside tests, all the `--custom-prop` object form (the 23rd grep hit is a comment); bare
    `<button>/<input>/<select>/<textarea>/<style>` 0/0/0/0/0 (the hits are comments). Includes every file changed
    since `0031c1ed`.
    **Open:** a `runId` GSI on `pipeline-runs` (retires the locator and the remaining Scans); the projection load
    fence (≈ 60 ms, two partitions × META/query/META) is the next floor; NFR 34b; the two pane nits above.
62. Activity/outbox loop pass, 2026-09-23 ~05:10–05:45 (hourly; as frank). **The platform outbox drains from a
    sparse index of pending rows, not the table (NFR #56; platform `614a699`, `66310cb`, `7e45530`; local table
    definitions `1f4b2004`).** Every `social-outbox` writer (publishDurable, publishWithOutbox, the room-join
    transaction) sets `pendingShard` = P0..P3; the drainer's PROCESSED/FAILED conditional write REMOVEs it, so
    `pending-index` (pendingShard, outboxId) holds only undrained rows and a poll is four shard Queries in ulid order —
    the #27 `OUTBOX#0..3` pattern. Boot adds the index with one additive UpdateTable; until DescribeTable says ACTIVE
    the drainer keeps the resumable walk; rows without a shard (an older pod) are adopted by a one-time walk that
    switches off after a clean pass; a listed row that is already terminal has its shard dropped so it cannot starve
    its shard. Lease, row-level conditions and the consumer's per-event marker unchanged. Processed rows already carry
    a 24 h `ttl` (TTL ENABLED); nothing was bulk-deleted. **Numbers** (9.5k rows, DDB-local `ReturnConsumedCapacity`):
    idle poll 592.5 RCU (20 × 200-row Scan pages every 2 s) → 4 empty Queries (0 reported locally; 2 RCU on AWS);
    one full stray lap 1,412 RCU once per process start. Write → PROCESSED, last 15 min before: p50 4.5 s, p90 11.2 s,
    max 71 s; after (157 rows, 151 of them work-graph lifecycle): p50 2.6 s, p90 4.6 s, max 4.8 s (bursts queue
    behind the 25-row batch). Jest: a run behind 8,000 processed rows is delivered with zero table reads after the
    stray check (fails on the old drainer); an unsharded stray is adopted and delivered once; 200 terminal-but-sharded
    rows do not block a run. **Incident (resolved):** DynamoDB Local left the new index `CREATING` without adding its
    SQLite column, and every `social-outbox` Put/Update failed `InternalFailure` from ~05:18 to ~05:27Z (the other
    agent's `pipeline-runs` `runId-index` was stuck the same way). A restart of the DDB-local container (emptyDir kept;
    backup copied first) made both ACTIVE; events written in that window were refused at the writer, not stranded. →
    NFR #57. **Pane leftovers:** WORK-144 now shows "Gateway · Coverage checks" once (ui-components `c3290ecb`
    2.372.2: `WorkNodePane` skips a line equal to, or 8+ chars contained in, banner/description/subtitle/excerpt;
    pinned in `a27ce007`, shasum of `dist/graph-NkEJgc5T.js` equal, frontend-dev restarted, served chunk curled). The
    "Pipeline run · Presentation agent · 2 tools" pane had no status because the host banner handled error and live
    runs only — the projection said `completed` all along; it now reads "Presentation agent finished · Finished 09:39"
    (`a27ce007`). The three old failures read "claude exited 1: Error: Input must be provided…" — the reader strips a
    leading run-id prefix at read time (`c991291`); stored rows untouched. Found live: the same panes listed a bare
    uuid under "Tools in this run" — the reader now uses a step's title or drops a uuid id (`5bdee19`, not yet seen
    live). **Metrics:** 23 `style=` outside tests, 22 the `--custom-prop` form + 1 comment; bare
    `<button>/<input>/<select>/<textarea>/<style>` 0/0/0/0/0 outside tests. **Open:** NFR #57; the deck-editor agent's
    uncommitted work pinned 2.372.1 locally — `a27ce007` pins 2.372.2 (a superset), don't re-pin backwards.
63. Deck loop pass, 2026-09-23 ~05:00–06:15 (hourly; as connor in my own Chrome tab, frank in a second; Playwright
    for the viewport numbers). **(1) Deck stage at 720 px — pass.** The dock's banner / scope row / chips moved INTO
    the composer (ui-components 2.372.0 `2aab5ede` → 2.372.4 `5b60666b`; host `260814bb`, pin `f3ffd0b1`):
    `RichChatComposer density="compact"` + one `status` line (notice / error / Undo offer), scope on the mode row
    (`modeRowEnd`), `suggestions` only for an empty focused input (above it; `?` menu when narrower); the pinned dock
    row capped at 50 % of the surface; `PresentationEditor` fits the stage to its column (`100cqh`), filmstrip and
    notes scroll, nav on the deck line, inline deck fields, a revision `Select` past five (reader too); crumbs
    yield under 640 px. Viewport 1280×720: stage 545×306 with the composer pinned (`ws4-17`); a 1280×720 WINDOW
    (577 px viewport): 333×187, whole slide in view, was 6–58 px (`ws4-18`). **(2) Reader follow bar — pass:** the
    reader renders the library `FollowModeBar`; Stop ends it (live as frank following connor). **(3) Byline hover
    card — pass:** collision-aware shift/flip in `PresenceAvatars` (live: +51 px, 8 px inside the pane).
    **(4) NFR #48 + #12 — done (platform `3aa7d64`):** mark-and-sweep with a 24 h grace under the sweep-leader lease;
    conditional deletes; `putBlob` sets no TTL (the one live hazard: shared deck blobs had a 30-day `ttlEpoch`);
    the row-size guard runs before the `.pptx` write; jest 12 incl. a slide shared by two decks surviving one's
    deletion. **(5) Sanity:** the deck-revise run card matches ("Nothing changed from v15" for a no-op run);
    the deck-preview skill gained the no-op card and the in-composer status/chips (and that a chip click starts a
    run). **Side effect:** the first 2.372.0 build put the chips under the input; my click ran "Tighten the
    bullets" on slide 1 (run `683bd4d7…`, 05:31Z) — no revision written; fixed 2.372.3. Tests: ui-components
    doc-editor 981, social+shared green, new `RichChatComposerDockDensity` 6, PresenceAvatars placement, view/editor
    revision picker; host doc-editor green except the known `ReviewModeIdentity`; `npm run typecheck` clean.
    **Open:** 300 px at a 577 px viewport needs a one-row composer while unfocused; no document-delete route (the
    #48 deleted-deck case is jest-only); the fs blob store's delete is check-then-delete.
64. Deck loop pass, 2026-09-23 ~06:00–06:45 (hourly; my own Chrome tab at a 1280×720 window; as frank on his
    `audit-deck-1790063881`, connor for the page doc). **(1) Slide space — pass (≥ 300 px).** Library first:
    `RichChatComposer collapseWhenIdle` (2.373.0 `feda03b4`) — one row (mode pill · input · Send) while empty and
    unfocused with no status; toolbar / mode row / scope / chips / Deck actions return when the caret enters the
    input; pill and Send presses never re-lay out mid-click; fade-up is opacity/transform only; `EditorShell`
    byline beside the title under 640 px tall (2.373.1 `b9ab65b8`). Host `d96a4ed8` turns it on in the deck,
    page/diagram and chat/DM composers. Pin procedure: SHA edited in place, grep after install, `shasum`
    `dist/doc-editor.js` `dcaed664…` equal, `tilt trigger frontend-dev`, curl of the served chunk has the new class.
    577 px viewport: idle stage **547×307** (was 333×187), focused 370×208, composer bottom fixed at 571
    (`ws4-19`, `ws4-20`); page 42/124, DM 42/138, diagram 42/124 px idle/focused, bottom fixed in each (`ws4-21`).
    **(2) NFR #36 — done (platform `2564f12`):** non-head slide lists → `deck-slides-<sha>.json` via `slidesRef`;
    readers resolve through the store; old rows migrate lazily; the save condition is unchanged; the sweeper opens
    manifests and deletes nothing if one is unreadable. 40 slides × 1,900-char notes × 20 saves: **290,679 →
    108,016 B** (jest); live `audit-nfr36-1790143756` (32 slides) 90,307 B. **(3) Drift:** the deck-revise run
    card for a non-head revision (`0d29ad6a…`, v11) renders its slides through the manifest; the deck-preview
    skill gained the idle-collapse behavior and storage refs, and its steps 6/7 were out of order.
    **No run or Send from me:** clicks in the idle inputs were on empty boxes (Run agent disabled); the chips
    appeared above and were not clicked. Observed, not mine: deck-revise runs wrote v11–v13 on
    `audit-deck-1790063881` between ~05:38Z and 06:09Z (activity feed "Connor Hoehn's Presentation edit run"),
    and the #36 subagent's one `git stash`/`pop` briefly stashed the NFR agent's uncommitted platform edits
    (restored intact, unstaged; it cost one pod restart). Tests: ui-components social 1162 (new
    `RichChatComposerIdleCollapse` 8), doc-editor 982; host doc-editor + social green except the known
    `ReviewModeIdentity`; `npm run typecheck` clean. **Open:** NFR #61 — a ~428 KB `.pptx` (40 slides, long notes)
    exceeds the durable copy's 350 KB and fails 500 instead of 413; an Undo offer keeps the deck composer expanded
    (by design; × collapses it).
65. Activity/scale loop pass, 2026-09-23 ~06:10–07:00 (hourly; as frank in my own Chrome tab; gateway scaled 1 → 2
    for the measurements and restored to 1). **(1) NFR #58 — duplicated pipeline frames across replicas, measured then
    fixed (`35751d6d`).** One client per pod on the deck-revise channel + `pipeline:all`, one revise on
    `audit-deck-1790063881`: 20 frames per client, 10 distinct, every one twice. Every replica pattern-subscribes the
    Redis relay, so once subscribed the bridge now delivers to its own sockets only; MQ's copy is still deduped by id
    (#35); MQ-only keeps cluster delivery. After: 10 frames, 0 duplicated (two live runs). **(2) NFR #51/#52 — presence
    liveness through distributed-core (`7001b6a9`).** `PubSubHeartbeatSource` → `FailureDetector` over a standalone
    `MembershipTable` on the shared Redis (500 ms heartbeats, SUSPECT 1.5 s keeps entries, DEAD 2.5 s drops them and
    tells each survivor's own sockets `offline`; a new or healed peer triggers a resync so entries converge); a closed
    socket's registry entry is released at close. Live, 2 pods: close → gone from the other pod's snapshot 71–73 ms
    (was 5.8 s); SIGKILL → 2.73 s (was 91 s); `kubectl delete --force` → 5.5 s from the command (~3 s is the kubelet's
    `preStop` sleep while the pod still heartbeats); SIGSTOP 2 s → no flap; 5 s → dropped at 2.1 s, restored 0.2 s after
    SIGCONT. **(3) Pane sweep** (2-activity day = All): WORK-144, Cloud terminal, Generate presentation, Sprint review —
    content, related-node buttons, revision picker (v2 swaps the preview), slide pager, larger preview, Reference in
    chat (chip, removed after), Open run (→ run-9, Running, agrees with the node) all work. **Defect fixed:** Open
    presentation at v2 landed on v4 slide 1 — the document page ignored `?revision=&anchor=` (`c669739d`, 3 vitest;
    verified live: v2 selected). Leftovers → NFR #62 (card `aria-label` says `completed` under "v5 generating"; the
    reference chip is invisible until the one-row idle composer is focused — deck agent's area; lightbox "1 / 1"; seeded
    run steps "unknown"). **(4) Metrics:** 23 `style=` outside tests (22 custom-property form + 1 comment), bare
    `<button>/<input>/<select>/<textarea>/<style>` 0/0/0/0/0 — unchanged. Jest: gateway pipeline-bridge/service/work-graph
    330, presence 113; frontend `npm run typecheck` clean.
66. Deck loop pass, 2026-09-23 ~06:55–07:20 (hourly; my own Chrome tab, as frank for the pane/DM/deck and connor for
    the run page). Closes NFR #62. **(1) Idle composer hid references — fixed in the library (2.373.2 `cfb9d0f2`).**
    `collapseWhenIdle` kept the reference row out of the one-row composer, so a "Reference in chat" chip only appeared
    on focus. References now sit in the idle row beside the pill (truncated, removable); an attachment, words or a
    pending command still expand it. 4 new tests (idle refs with/without modes, attachment, command); the old test had
    asserted the bug. Live: Active Now → Sprint review → Reference in chat → DM composer stays 42 px, collapsed, chip
    "Sprint review · v4 · Slide 1" visible (removed after; Send never pressed). Deck editor: its slide chip shows; the
    Undo offer kept it expanded as designed. **(2) Card accessible name** — `WorkActivityNode` derives it from the
    rendered state: live `Sprint review, v5 generating` (was `completed`); no green border while generating; 2 tests.
    **(3) Lightbox "1 / 1"** — host `82b9ad10`: `previewLightbox.ts` builds the images from every slide handle of the
    shown revision out of the batch-fetched cache (`useArtifactPreviews`, NFR #43 route), opens on the reader's slide,
    pages via `onNavigate`; the lightbox revision joins the fetched set. Live `1 / 8` → `3 / 8`. 4 vitest.
    **(4) Seeded run page** — both: the seed's `pipeline-definitions` row had no `definition` (the shape the repo reads),
    so the run page had no nodes and `StepTree` passed `'unknown'`; and the card's start came from the seed-stamped
    "started" event. Reader fixes: `StepThread` titles an undefined node by its step id (lib, 3 tests; live
    `1. Slides / 2. Charts / 3. Files`); platform `378df86` takes the node's `startedAt` from the run record (2 jest).
    Seed writes `definition {name, nodes}` only when absent — existing rows untouched. **(5) Skill drift:** the idle row
    now shows the reference chip — updated. Pin procedure: SHA edited in place, grep after install, `shasum` of
    `social.js`/`graph.js`/`pipelines.js` equal, `tilt trigger frontend-dev` → ok 07:10:48Z, served
    `RichChatComposer-BFcPTBMC.js` has the new class. Tests: ui-components graph/social/pipelines 2390 green; host
    work-graph/doc-editor/social/pipelines 2228 green except the known `ReviewModeIdentity`; platform work-graph 190;
    `npm run typecheck` clean. **Observed, not mine:** a deck-revise run on `audit-deck-1790063881` by dev-frank at
    07:14:09Z, request id `audit-nfr59-…` (the NFR agent's #59 audit) — my clicks there were on the status ×.
    **Open:** the reader's page header still shows the raw pipeline id for pre-existing seeded rows (no `definition`);
    the × on the deck's Undo offer did not visibly dismiss it in this pass (two clicks) — unconfirmed, re-check.
67. Activity/scale loop pass, 2026-09-23 ~07:15–08:10 (hourly; as frank in my own Chrome tab; gateway 1 → 2 → 1
    replicas for the presence measurement). **(1) NFR #22 — changes on a New York day arrive as deltas.** Three
    causes: the local-day watermark was a sum of two UTC partitions' revisions (now packed; replay merges both logs —
    platform `ba97074`); every new node moved the authorization revision, so the gateway invalidated on almost every
    change, UTC days included (revision is now an additive set hash; a replay naming the stream's revision advances it
    only when the created entities explain the whole difference — `ba97074`, gateway `cce4b54c`); a shared viewer reset
    on every edit to a node it cannot see (skipped once the set is checked — `44c0343`). And realtime-modules' v2 hook
    rejected every v2 delta frame and refetched (0.82.1 `afb9fc1d`, host pin `928f48f4`, full pin procedure: SHA
    after install, `shasum` equal, vite restarted at 04:00:46, served chunk carries `parseDeltaV2`). Per change, node
    WS client: connor's own day 161 B invalidate + 174–180 KB refetch → one 72 KB delta (1.7 KB graph + cursor, 70 KB
    v2 view); frank on connor's day `reset` + 163 KB → one 52 KB delta. The view is the remaining weight (NFR #66).
    **(2) Presence after a split** (`7c195291`): a pod that declared a peer DEAD now sends `update` for each entry it
    dropped when the healed peer re-writes it. 2 pods, SIGSTOP of B's node process from the colima VM: 5 s freeze ×2 →
    offline on A at 2.67/2.71 s, back online 100/99 ms after SIGCONT (was: not until the viewer moved); 2 s → no frames.
    **(3) Pane sweep** (re-seeded; the rail was empty): Transcript, Generate presentation, Sprint review and Cloud
    terminal panes all open with their content and actions; the card name reads `Sprint review, v3 generating`
    (NFR #62 fix live). Found, not fixed (deck blob storage is the NFR agent's): Sprint review's v2 preview says
    "This image is no longer stored" after the pod restarts. Browser confirmation of (1) is incomplete — platform-api
    restarted about once a minute from another agent's live_update and frank's panel kept dropping to "Shared work is
    unavailable" without retrying (NFR #68, #69). **(4) Metrics:** 23 `style=` outside tests (custom-property form +
    comments), bare `<button>/<input>/<select>/<textarea>/<style>` 0/0/0/0/0 (one comment hit) — unchanged. Also: the
    colima node went into disk pressure at 03:17 (kubelet image GC freed 67 GB; taint cleared 03:22), which evicted
    platform-api and held new pods Pending. Tests: platform routes/deck/repositories/work-graph 2297, gateway
    work-graph 96 + cluster/presence 371, realtime-modules client 664; `npm run typecheck` clean. **Open:** #66 view
    patch, #67 cursor check on subscribe, #68 panel retry, #69 browser confirmation.
68. Deck blob incident, 2026-09-23 ~08:05–08:40 (Sprint review v2 pages "no longer stored", reported in 67(3)). **Not a
    sweep loss:** the seeded row for 09-23 has no revision slide records, so every outline page handle
    (`<node>.v2.slide-N`) 404'd while the cover served. Seed now writes `revisionSlides`; today's row repaired with a
    conditional update (24 inline SVGs from the seed's own renderer, nothing deleted). The audit hardened the sweeper
    anyway (platform `8a2970d`): unfiltered row scan, embedded-key marking, fail closed on unknown shapes, ttl cleared
    on 42 referenced mirror items. Standing gap: the fs blob volume is declared but not mounted, so pod replacements
    wipe the primary; the mirror is the only durable copy (NFR #70).
69. Activity/scale loop pass, 2026-09-23 ~08:15–09:05 (hourly; frank in my own Chrome tab, Node WS client as
    connor and frank; platform was at 2 replicas until ~08:30, so code/tests first). **(1) NFR #66 — the view
    travels as a patch.** Shared `diffWorkGraphViewV2`/`applyWorkGraphViewPatchV2` in realtime-modules (0.83.0
    `104ee14`, format fixed in 0.83.1 `174c2fe`): efforts by `id`, details by `nodeId`, event buckets by `at`
    (upsert/remove; order as indices only when it moved). The gateway keeps the last view it sent per subscription
    and sends `viewPatch` to a reader that subscribed with `viewPatch: 1`, whole view on a subscription's first frame
    or when the patch is not smaller (`e29039f5`); the hook applies it only on the view of the frame at
    `baseWatermark`, else resyncs with the graph kept. Per change, one subscription: **connor's own day 79.4 KB →
    3.3 KB; frank on connor's day 51.8 KB → 2.3 KB** (first frame per subscription stays whole). The first cut
    was 9.3 KB — the edited detail moves to the top, so the order was 60 ids (4.7 KB); indices fixed it.
    **(2) #67 — cursor behind the revision.** The gateway verifies signature/expiry/person scope, keeps the cursor's
    revision as the label and replays with `fromPolicyRevision` (`e29039f5`); live, the race then still failed in
    the live feed ("live barrier authorization changed"), fixed by starting the feed at its barrier's revision
    (`f182251f`). Live race (edit between snapshot and subscribe, revision moved): the missed change arrives as a
    delta, the next as a 3.3 KB patch — no error frame. **(3) #69 — why the browser never got deltas.** The panel
    subscribes for its whole local day `[00:00, next 00:00)`; the platform answers with the end normalized to
    23:59:59.999, and the gateway demanded an exact echo, so every change was `reset-required` + a 162 KB GET.
    Now the answered window only has to sit inside the requested one (`3ee23e8a`). Browser, frank on connor's day,
    3 edits: before 3 resets + 3 graph GETs; after **3 deltas (51.9 KB whole, then 2.3 KB and 2.5 KB patches), 0
    GETs**. **(4) #68 — retries.** `useWorkGraph` backs off (from `reconnectDelayMs`, ×2, cap 15 s, jitter) on a
    snapshot error without a 4xx and on a dropped socket, reports `error` only after 20 s, keeps retrying, and a
    4xx stays final (0.83.0); a GET that hangs is abandoned after 10 s (0.83.2 `15db477`, host `46b08efc`). Live,
    gateway process killed in place (`kill 1`, pod kept): first run (before the timeout) recovered by itself at
    ~78 s but showed "unavailable" 40–62 s because one GET hung 30 s; second run with 0.83.2: "Loading" for 2 s,
    one GET, ready, the next edit a delta, never "unavailable". **(5) Metrics:** 23 `style={` outside tests (all
    custom-property form), bare `<button>/<input>/<select>/<textarea>/<style>` 0/0/0/0/0 (every hit a comment) —
    unchanged; this pass added no UI. Tests: realtime-modules work-graph + client 168, gateway work-graph 105,
    frontend work-graph 252; `npm run typecheck` clean. **Open:** a transient platform failure right after a
    gateway boot still reaches the browser as `invalidate(source-authorization-unavailable)`, which clears the
    panel before the refetch (conservative, but a flash); the first frame of every subscription is still the
    whole view (~52–80 KB); the gateway still receives the whole view from the platform on every change (internal
    hop); a `live` window ending in the future made my own client's replays incomplete (seen once with a raw
    `+24h` window, not with the browser's normalized one — not chased).
70. Deck loop pass, 2026-09-23 ~07:55–09:30 (hourly; my own Chrome tab as frank, the deck's owner; the NFR agent was
    running 2-replica platform tests and redeployed DDB/platform/gateway several times — live steps waited for 1 replica
    and a pod ≥ 2 min old, and the outages it caused are in the findings). **Created:** presentation
    `beeca980-0155-4fdf-99ec-618dbf26c337` ("audit-e2e-1790150600", v1–v4). **(1) Run header raw id** — host
    `042a5e93`: `pipelineDisplayName` (definition name, else the slug as words — "Active now presentation agent" — or
    "Pipeline 1a2b3c4d" for a uuid); rows not rewritten; all-runs uses it too; 3 tests. **(2) Undo ×** — reproduced
    two causes: the × was a 16×12 px target (a click beside it did nothing), and dismissing the post-run notice handed
    the line straight to the history-derived offer for the same revision (looked like a dead ×). Fixed: host
    `9ea78501` (one × clears both), lib 2.373.3 `76f72c56` (24 px targets; a status control that unmounts on press
    left focus on `<body>` with no blur, so the idle dock came back 69 px with the suggestion chips — now reset, chips
    never on the collapsed row). Live: one click dismisses, idle dock 42 px. **(3) E2E walk** (pass/fail, timings):
    fixture from `active-now-2026-09-23-planning-recording` — first call fell back to the fixture ("slides[0]: unknown
    field 'subtitle'"; platform `558faae` lifts a title-slide subtitle to the deck, 2 tests), then `source: model`,
    3 slides, 8.0 s ✅; preview 4 SVGs (1.1–1.2 KB, non-empty), honest labels, 0.06 s ✅; save via New document →
    Presentation → From a transcript, v1 in < 10 s ✅; editor filmstrip, 16:9 stage 547×307, idle composer 42 px,
    byline ✅ — **but after a reload the owner got the read-only view**: the gateway list read one DynamoDB Scan page
    (40 of 47) — gateway `3a463e64` paginates + projects (NFR #79), ✅ after. Byline lost "Owned by" after a gateway
    rollout (sidecar name) — host `5633e3ed` directory fallback (NFR #80). Slide-scoped edit: first "Nothing to change"
    (grounded), then title rename → v2 in 10.9 s with real phases (Reading sources → Writing → Checking → Done),
    Undo offered at 11.9 s ✅. Field-scoped edit: **Deck actions was unusable** — the menu opens in a portal and
    focuses its first item, the composer read that as blur, collapsed and unmounted the menu (lib 2.373.4 `cf9aa17b`
    defers the decision one task, cancelled by a focus from its own React tree; 1 test, 2 tests await a tick). Then
    bullet 2 → first run refused ("material does not tie Frank to it", nothing written ✅), second → v3; the gateway
    restarted mid-run so the frames were lost and the strip sat on "Checking the edit" — host `e349d162` reads the run
    after 15 s of silence (NFR #81): settled at 20.1 s (server 5.6 s) ✅. Open run → run card "v3 written · from v2 ·
    1 slide changed of 4", only the changed slide ✅. Undo → v4, spec byte-equal to v2 (sha1 `f3f5dd0406`) ✅; during
    an outage it said "the edit may not have started" — host `6d7e9720` says nothing was restored. Present: arrows did
    nothing until clicked — lib 2.373.5 `df8803de` `PresentationView autoFocus`, host `7fe0dab2` ✅. `.pptx` fetch
    200, 74,403 B, `PK` header, 18 ms ✅ (one 500 from the Vite proxy during a pod swap). Active Now pane as frank:
    revisions v1–v4, pager `Slide 2 of 4`, previews from the batched cache (no per-slide GET on switching to v3),
    lightbox `2 / 4 → 3 / 4` ✅; **Open presentation at v3 opened the newest on slide 1** — host `10d593d4`: the
    owner's editor honours `?revision=&anchor=` (2 tests), live v3 / slide 2 ✅. Also: a raw `TypeError` "Failed to
    fetch" reached the composer during an outage — host `9ea78501` names it. Pin procedure ×3 (SHA edited in place,
    grep after install, shasum of `social.js` / `RichChatComposer-*.js` / `PresentationEditor-Bdj6fonX.js` equal,
    `tilt trigger frontend-dev` → 08:41:48Z / 08:55:17Z / 09:09:47Z, served chunks carry the change). Tests: lib full
    9152 green; host doc-editor/pipelines/work-graph 2179 green except the known `ReviewModeIdentity`; platform
    `deckFixture` 22; gateway jest 2; `npm run typecheck` clean. **(4) Skill** updated (drift below).
    **Open:** the Active Now detail pane at 1280×577 gives its body 104 px (836 px of content) and the panel overflows
    the page by 74 px (the page scrolls); the same deck is named "Audit E2E" (spec title) on some nodes and
    "audit-e2e-1790150600" (document title) on others; the placeholder reads "change the bullet 2"; "Open run" drops
    `?as=`; the run header says "by dev-frank" and the trigger's `requestedByName` is the id; NFR #80 proper fix.
71. Activity/scale loop pass, 2026-09-23 ~09:15–09:45 (hourly; frank in my own Chrome tab, Node probes as connor and
    frank, 1 platform + 1 gateway replica). **(1) Outage ≠ revocation.** The gateway now sends `invalidate` only for a
    decision the platform made (deny, a grant state, a revision it refused to advance). A 5xx, a timeout (platform
    calls now abort at 10 s), a refused connection or an `unavailable` decision — at subscribe, before a delivery, on
    revalidation, or in the feed — sends `reset-required(source-unavailable)` (gateway `802aa41c`). realtime-modules
    0.84.0 (`b51fe6fe`) adds the reason and keeps the graph through it, through a dropped socket and through 5xx/timeout
    snapshots until `outageGraceMs` (20 s), then clears with the error; refusals and `invalidate` still clear at once
    (host pin `edb49d0d`). Tests: realtime-modules 811 (3 new), gateway work-graph 118 (14 new), platform work-graph +
    route 208 (4 new). Live: gateway process killed in place (`kill 1`, pod kept) with frank's panel open — the canvas
    never dropped below its 6 nodes, never showed Loading/unavailable, and came back live. **(2) Internal hop
    incremental + NFR #75.** `replay` with `feed: 1` (platform `5076f52`) runs through the current watermark, answers
    with the access decision it was produced under, builds no view when nothing moved, and sends the view once — as a
    keyed patch against `baseViewId` (per-pod `FeedViewCache`, scope-bound, 256 × 10 min) using the same
    `diffWorkGraphViewV2`/`applyWorkGraphViewPatchV2` as the browser hop. The gateway feed makes ONE call per change
    (was authorize + replay + a pre-delivery authorize) and falls back to the two-call path on a 400. Per change,
    internal hop: **frank 153 KB → 2.0 KB, connor 229 KB → 3.1 KB** (first call per feed whole: 52/74 KB); call time
    1.09–1.2 s → 0.47–0.87 s. Five editor-style edits (`updateId`) on one subscription: **platform CPU 10.0 s → 5.1 s**
    (idle 0.7 s per 27 s), **edit→frame 2.1–2.5 s → 0.87–1.29 s**. **(3) First frame:** permessage-deflate on the
    gateway (≥ 1 KB frames, level 1, no context takeover): connor's first delta **74.7 KB → 15.1 KB on the socket**
    (level 6 would be 13.7 KB; not worth the CPU). **(4) Sweep:** Sprint review pane opens (v3 failed / v2 available,
    revision tabs, preview renders, Reference in chat). Work-graph frontend files: 0 `style={`, bare
    `<button>/<input>/<select>/<textarea>/<style>` 0/0/0/0/0; no UI added. **Open:** the node card's "Preview could
    not be loaded" after a platform restart does not retry by itself (Retry works); the first frame is still the whole
    view before compression (a snapshot-based base would make it a patch); `FeedViewCache` is per platform pod, so
    with 2+ replicas a call landing on another pod gets a whole view (correct, bigger).
72. Deck loop pass, 2026-09-23 ~09:55–10:25 (hourly; my own Chrome tab as frank; the NFR agent restarted the local
    DynamoDB twice, so code and tests came first). **(1) Active Now pane at 1280×577:** the canvas asked for 320 px
    (`min-h-80`) and the owner's sharing controls took 40 % of the column, so the pane's body got 104 px and the page
    scrolled by 74 px. ui-components 2.373.6 `40e0b3bc` gives the canvas a 160 px floor; host `ca27dbb2` folds the
    controls into a "Sharing and requests" `CollapsibleSection` in the side panel and hides them while a node's pane
    is open. Live: 1280×577 page 577 px (was 651), pane 396 px, body 299 px (was 104), preview and body scroll inside
    the pane; 1600×900 (iframe at that viewport) page 900, pane 703 / body 606, canvas 518 ✅. **(2) Deck name:** the
    deck step's produced event carried the spec title ("Audit E2E") and the graph kept it; platform `5869b29` names a
    document node by its stored title and a deck step writing into an existing presentation reports that title;
    `40c12d1` renames its "<name> · revision" nodes too; host `5db24c85` uses the document title in the editor, dock
    chip and presenter. Live: 0 "Audit E2E · revision" after, the pane says `audit-e2e-1790150600` (the cover slide
    still reads "Audit E2E" — that is its content). **(3)** Placeholder "change bullet 2" / "change the title".
    **(4)** The deck dock's Open run used `window.location.assign` (no `?as=`); now `useNavigateOptional`. **(5)** Run
    header and runs panel say the requester's display name (`runRequesterLabel`: a real `requestedByName`, else the
    people directory, else the id); the revise run now sends `requestedByName`. **(6) NFR #86:** a failed preview
    retries itself (2/5/15/30 s, bounded), at once when the graph stream is `ready`/`partial` again or the browser
    goes `online`; a 404 stays final; Retry stays. **(7) Skill** updated (Open run, naming, pane). Pin procedure: SHA
    edited in place, grep after install, `graph-CYnsebB0.js` shasum equal, `tilt trigger frontend-dev --port=11350`
    (restarted 10:15Z), served chunk has `min-h-40`. Tests: lib graph 173; host doc-editor/pipelines/work-graph/pages
    green except the known `ReviewModeIdentity` (fails at HEAD too); platform work-graph-v2 27, deck/work-graph 230;
    `npm run typecheck` clean. **Open:** NFR #80 proper fix (the NFR agent's); a node's banner repeats the title
    ("v4 ready · audit-e2e-…"); the spec title is not yet shown as a subtitle where it differs.
73. NFR loop 12, 2026-09-23 ~09:55–10:25 UTC (DynamoDB pod stopped 4× and the gateway restarted once, all recorded
    in the NFR doc). **A DynamoDB outage no longer drops sockets (#76):** the culprit was the 1 s work-graph
    source-outbox drain tick (`void drainTick()`), now a backoff tick; failed DynamoDB requests carry their caller;
    a process guard keeps serving on a failed remote request (incl. node-redis socket drops) — 5/5 probe sockets held
    through every stop. **Deck bylines survive restarts (#80):** realtime-modules 0.85.0 persists the owner's name on
    the row; legacy rows are named on their owner's next list. **#77:** 1,332 expired `WG#` rows reaped (−49 % bytes).
    **Test health (#87):** 17 of 18 gateway failures were a stray `src/node_modules` (jest now refuses it); one real
    regression (`a0bdcce1` contract fingerprint). Found: Redis OOMKilled with no limit (#88).
74. Activity/scale loop pass, 2026-09-23 ~10:00–10:40 (hourly; frank in my own Chrome tab, Node probes as connor and
    frank; 1 platform replica, gateway scaled 1 → 2 → 1). **NFR #85: the first frame patches against the snapshot.**
    The hook fetches a snapshot before every subscribe (reconnects too), so the browser always holds the view the
    first frame used to repeat. realtime-modules 0.86.0 (`9a49a178`) asks the snapshot with `viewBase: 1`, seeds its
    patch base from the snapshot when it carries `viewHash`, and subscribes with `baseViewHash`; the strict v2
    validator accepts only a 43-char base64url there. Platform (`12aca90`, `852d533`) stores the view in the shared
    Redis under `wg:viewbase:<sha256>` bound to org/viewer/person/day/timezone/watermark (120 s; 57–82 KB a key;
    ≤ 150 ms or no hash). Gateway (`d4215f79`) reads it after access + cursor checks, recomputes the hash over its
    own scope, and seeds `sentView`; anything else → whole view. Host (`c63b8dc3`): `viewBase=1` on the snapshot
    URL, `baseViewHash` on subscribe, pin checked (grep, shasum equal, frontend-dev serving `viewBase: 1`). First
    frame (deflate on), fresh and reconnect: **connor 74.4 KB JSON / 15.0 KB wire → 3.3 KB / 1.9 KB, frank 51.2 KB /
    13.9 KB → 2.0 KB / 1.6 KB**; a fresh second gateway replica patched the same (connor 3.3 / 7.6 KB, frank 2.0 KB).
    Browser: frank's panel loaded with `viewBase=1`, three edits by connor applied with no second snapshot GET (a
    patch that did not fit would have resynced). Tests: realtime-modules 1492 (2 new), gateway work-graph 125
    (7 new), platform v2 route + viewBase 30 (3 new), host work-graph 257 (2 extended). **Open:** the first page
    load's snapshot answered 503 once before its retry succeeded (DynamoDB pod had just restarted — the NFR
    agent's run, not investigated); `FeedViewCache` (platform → gateway hop) is still per platform pod — with the
    Redis base store in place it could use the same content-addressed keys; Redis needs #88's `maxmemory` before
    view bases grow with viewers.
75. Deck loop pass, 2026-09-23 ~11:00–11:40 (hourly; my own Chrome tab as frank, the deck's owner; the NFR agent
    restarted Redis and the k8s API timed out for ~10 min, and the Tilt :13001 forward wedged — I restarted the Tilt
    daemon at 07:23 local, the coordinator again at ~07:40). **(1) Canvas/list overlap at 1280×577:** the accessible
    list was a 240 px `shrink-0` row under a body that could shrink below the canvas floor, so it drew over the footer
    and zoom controls. ui-components 2.374.0 `b0d6b085` + 2.374.1 `c4543568`: in a panel under 720 px the list takes
    the canvas REGION (canvas stays mounted underneath, `inert`, same fit); with a node selected and the fit below the
    readable zoom the region switches to the list by itself ("Show the graph" returns it, per selection) — including
    under a host-placed pane (`detailsPlacement: 'none'`, Active Now). Live 1280×577: page 577, region bottom = footer
    top (489.5), toggle and footer in their own rows, pane open → list + "Show the graph" ✅; 1600×900 (iframe): the
    2-activity fit is still 0.29× (canvas 510×534), so the list shows there too, region bottom = footer top 828.5 ✅.
    **(2) Banner echo:** host `8137ce23` drops `description: node.title` from "vN ready"; the lib also drops any banner
    description that only repeats the pane title/subtitle. Live: "v5 ready" alone ✅. **(3) Deck heading as subtitle:**
    platform `0242644` stores `heading` (spec title) on each revision and `GET …/revisions` sends it only where it
    differs from the document title (`revisionHeading`, fold-insensitive); `PresentationView subtitle`; host
    `deckHeadingSubtitle` → editor byline "Owned by Frank Davis · Titled “Audit E2E”", Present, run card ✅. The
    Active Now pane cannot show it yet: `validationV2` `exact()` rejects unknown artifact keys (NFR #93). **(4) Walk
    (beeca980, frank):** slide-2 edit "one word shorter" → v5 in ~4 s (phases Writing the edit → Saving → done; run
    5.5 s: load 13 ms, revise 4.5 s, write 871 ms); run card "v5 written · from v4 · 1 slide changed of 4", only the
    changed slide, subtitle ✅; Present focused, → paged ✅; `.pptx` v5 fetch 200, 74,398 B, `PK`, 36 ms ✅; Active
    Now pane v1–v5 with the v5 preview ✅. **(5) Data layer:** the deck-revise requestId claim was Redis `SET NX EX
    24h` — evictable under the volatile-* policy and lost on every Redis restart; platform `000f21a` moves it to a
    DynamoDB conditional put (`deck-revise-claims`, TTL 24 h, 503 when unreachable) — NFR #92. Pin procedure: SHA
    edited in place, grep after install, `graph-D_m5FrMF.js` shasum equal, `tilt trigger frontend-dev --port=11350`,
    served chunk has `work-activity-list-region`. Tests: lib graph 176 + PresentationView; host doc-editor/pipelines
    728 (known `ReviewModeIdentity` only), work-graph 258; platform revisions/presentationDocuments 38, claims 19;
    `npm run typecheck` clean. **Open:** the run page header still says "Running" after reload although the server
    record is `completed` at 11:32:37 (304s on `GET /api/v2/pipelines/deck-revise/runs/15655b83…` — probably a cached
    or locally-held run state winning; not investigated); the accessible list shows every item of all 9 activities
    (~320) rather than the 2 shown, and does not mark or scroll to the selected node; NFR #93 (pane heading); the
    claims table has not been exercised live beyond this one run.
76. Deck loop pass, 2026-09-23 ~12:00–12:40 (hourly; my own Chrome tab as frank, the deck's owner). **(1) Run page
    said "Running" after the run finished:** two causes. The stored row: `pipeline-runs` rows are written as full
    puts by concurrent bus handlers, and the checkpoint put taken after the last step (`lastEventAt` 11:32:37.543)
    landed after the run-completed put (.549), so `15655b83` stayed `running` in DynamoDB while the executor's live
    record said completed; the runs LIST reads the table, the run page's runs context is seeded from the list, and
    the page took the context's `status` over the fetched record unconditionally. Platform `e29e114`: a non-terminal
    put is conditioned on the stored `completedAt` not being newer than its `lastEventAt` (resume-from-step still
    writes), `putOwned` reports `superseded` apart from lost ownership. Host `1d077270`: `mergeRunLevel` (finished
    wins unless a resume came after the finish) and a replayed `run.started` older than the finish is ignored.
    Side effect seen: the 12:03 platform restart "resumed" the stale row (`resumeCount 1`, completedAt 30 min late,
    no extra revision written). Live: fresh run `0b2d7db9` (slide 2, v6, 4.3 s) — header Completed after the run
    and after a reload, list row `completed` ✅. **(2) NFR #93 done:** realtime-modules 0.87.0 `23ec5d77` (optional
    `artifact.heading`), platform `f4b1606` (reader keeps each revision's heading, builder sends the newest through
    `distinctHeading` only where it differs from the name, pin), gateway root + `src/` and host pins in `1d077270`
    (src lock edited in place). `validationV2.js` sha1 `0767dcaa…` equal in the build, all installs, both pods and
    the served host module. Live: Frank's pane "Presentation · Titled “Audit E2E” · Yours", v6 ready ✅. **(3) Skill:**
    deck-preview names the heading subtitle everywhere, the reload check on the run header, and that a stale
    running row gets resumed on restart. Tests: platform pipeline 1294, deck + reader 254; realtime-modules
    work-graph 136; host pipelines + work-graph 1500 (6 failures in `runCompare`/`pipelineStats`, failing at HEAD
    too); gateway work-graph 125; `npm run typecheck` clean. **Open:** the model's "one word shorter" edit renamed
    "Managing release risk" to "Release risk management" (same length) and said "one word fewer" — the check step
    does not verify the claim; the old run `15655b83` keeps its resumed duration (1832 s); the accessible-list items
    from item 75 are unchanged.
77. Activity/scale loop pass, 2026-09-23 ~12:15–13:05 UTC (hourly; Node probes as connor and frank through my own
    supervised port-forwards :23001/:28080 — the Tilt forwards dropped on each pod swap; a platform pod swap by another
    agent at 12:56 voided one 50-viewer run, re-run after it settled). **(1) Accessible list follows the canvas:**
    ui-components 2.375.0 `a08990c7` — the list shows only the activities the canvas shows (`panel.max`, the kept
    activity, newest first), grouped under each activity's title; an activity past the cap that holds the selection is
    still listed; footer "Showing X of N activities" + "Show all N activities" sets the same cap as the header's "All N
    activities"; the selected item has `aria-current="true"` + a primary ring (token classes) and scrolls into view.
    Host pin `5f045974`: SHA edited in place, grep after install, `graph-DlHxIrGj.js` shasum equal, `tilt trigger
    frontend-dev --port=11350`, served chunk has `work-activity-list-more`. Tests: lib graph 177, host work-graph 259,
    `npm run typecheck` clean. Not checked live in Chrome. **(2) NFR #95 was not a base miss:** the 169 B first frames
    were `reset-required` — gateway→platform calls on the subscribe path hit the 10 s timeout on a CPU-pinned platform
    ("The operation was aborted due to timeout", reported as `replay-unavailable`); the probe had counted every
    non-patch frame as whole. **(3) NFR #94 profile** (CDP `Profiler` on the pod's node via SIGUSR1, 20 s at 25
    subscribers): `/internal/work-graph/authorize` 675 requests in 3 min — the gateway's 1 s `revalidateAll` sent one per
    stream and its ticks stacked when calls took > 1 s; each call queried + hydrated the whole day partition (AWS SDK
    parse ≈ 20 % and GC ≈ 26 % of busy CPU) and re-ran authorization. After a change signal all streams of the person
    posted the same feed replay at once (25 graph + view builds; 17 of 25 streams reset). Fixes: gateway `dddf6126`
    (one authorize per (viewer, query) per tick, no stacked ticks; a timed-out/refused platform call is
    `source-unavailable`, so the browser backs off instead of refetching at once), `b6b538b0` (identical feed replays in
    flight share one call, each stream gets its own copy); platform `5b28108` (overlapping identical /authorize share a
    pass), `40d46f6` (the read path reuses a hydrated partition while a consistent META read shows the same revision;
    writers unaffected; 256 partitions per process), `d64a02e` (the 150 ms view-base deadline is decided after that
    loop turn's I/O — 1 of 10 snapshots lost its `viewHash` to a blocked loop). **Numbers** (2 viewers alternating,
    sequential snapshots, one doc edit, then hold): before at 25 — snapshot p50 3.3 s / p95 12.4 s, 13 of 25 streams
    reset, 12 live streams held the pod at 291m (throttled 8.7 s per 30 s); after — 1: 1/1 patched; 10: 10/10, p50
    1.6 s / p95 1.9 s; 25: 25/25, p50 1.7 s / p95 2.1 s, 213m (2.9 s throttled); 50: 50/50 patched, p50 1.8 s / p95
    2.3 s, 249m (4.4 s throttled). Tests: gateway work-graph 129; platform work-graph + repositories 610 (+ single-flight,
    held-partition, blocked-loop cases). **Open:** the probe has two viewers, so dedupe carries most of the win; N
    distinct viewers still cost ~1 authorize/s each (~70–90 ms CPU) until NFR #21 (event-driven revalidation) — NFR #101.
78. Deck loop pass, 2026-09-23 ~13:00–13:25 UTC (hourly; my own Chrome tab as frank, the deck's owner, on
    `audit-e2e-1790150600` / `beeca980`). **(1) The edit's claim is now checked by the run, never taken on the model's
    word** (open since item 76: "one word shorter" had renamed a 3-word title to another 3-word title and the note said
    "one word fewer"). Platform `056153d`: `deck-revise` runs `load → propose → check → write`. `check`
    (`deck:revise-check`, `src/deck/deckConstraints.ts`) parses the instruction with a small deterministic parser — no
    model — into countable constraints ("shorter", "one word shorter", "10 words or fewer", "under 40 characters",
    "fewer bullets", "three bullets", "add / remove a bullet or slide", "keep the title", "remove the notes"; 22
    phrasings under test) scoped to the field, the slide or the deck (a bare "shorter" on a slide is the whole slide's
    words; the nearest noun before the phrase names the part); measures the proposal before and after; on a miss asks
    the model ONCE more with the numbers ("Title has 3 words; before it had 3. Make it 2.") against the deck as it was;
    still missed → `constraint-not-met` (422) with the measurements, nothing written. The summary the run records is
    the model's sentence(s) minus any the numbers contradict (the summary's own claims are parsed and measured too, so
    "made it shorter" on an unasked rename is dropped), then `Measured: Title: 3 → 2 words.`; the write output carries
    `facts[]` and `retried`. The document-edit definition takes an optional check stage; the work graph reads the
    checked summary over propose's claim. Host `7796acb0`: `DeckCheckOutputCard` on the check row (fact chips, "Asked
    the model again", the phrases counted, the summary; failed → "Edit not saved" + error verbatim), fact chips on the
    revision card, and `deckReviseRunOutcomeOf` reads the write step first so the composer status line carries the
    measured summary. Data layer: the proposal is `propose`'s recorded step output, so a retried check never re-runs
    the model for a proposal already on the run; at most one extra model call per check attempt; a refusal writes no
    revision; no new storage. Tests: platform deckConstraints 35, pipeline +5 (retry with numbers, second miss fails and
    writes nothing, impossible ask, contradicted claim dropped, phases), routes/definition step lists; host stepOutputs +
    deckApi 65 (+8). Live as frank: API run `dcc46dc5` "make this slide's title one word shorter" → v7, check output
    `facts ['Title: 3 → 2 words'] retried false`, summary "…Measured: Title: 3 → 2 words." ✅; `1e84ef96` "make the title
    0 words" → failed at `check`, `constraint-not-met: … Title has 2 words; it must have exactly 0. Measured: Title:
    2 → 2 words. Nothing was saved. (A second try was not possible: slides[1].title: required.)`, head stayed v7 ✅;
    composer run `eaf73c9b` → v8, status line "Changed title from 'Risk management' (2 words) to 'Risk' (1 word).
    Measured: Title: 2 → 1 word." ✅. **(2) Re-audit:** run page `dcc46dc5` — check row card "Title: 3 → 2 words",
    "Counted in the instruction: 'one word shorter'", write row "v7 written · from v6 · 1 slide changed of 4" + the same
    fact chip and summary, slide preview ✅; `1e84ef96` — check row "Edit not saved" with the measurements, no write row
    ✅. Active Now pane (Frank's, accessible list): both runs with a "Check the edit" step; summaries read the measured
    text, the failed one "The edit did not do what was asked: Title has 2 words; it must have exactly 0. Measured…" ✅.
    Drift found, open: the failed run's header offers "Retry from failure" / "Resume from here" and an "UnknownError"
    category for a constraint refusal — resuming re-checks the same recorded proposal and fails the same way; the
    executor's classification does not know a refusal from an outage. Also: a dev identity in the URL is a first name
    (`?as=frank`); `?as=dev-frank` lands as the tab's default user and the owner sees the read-only view — noted in the
    skill. **(3) Skill:** deck-preview documents the check step, `facts`/`retried`, `constraint-not-met`, the check card
    test ids, and "read `facts`, not the prose". NFR #104 recorded.
88. Pause-reason loop pass, 2026-09-23 ~17:55–20:15 UTC (hourly; library + platform + host; Playwright's own chromium;
    checkpoint `scratchpad/state/deck-loop.md`). **(1) NFR #126 done — a waiting run says why.** Contract: realtime-modules
    0.92.0 `988ee39b` (tag `realtime-modules-v0.92.0`) — optional `ViewerWorkActivityDetail.pause`
    (`{reason: 'awaiting_approval' | 'paused_at_breakpoint', step?}`), validated only on a `waiting` run/agent node.
    Platform `e34e90f`: the pause transition writes `pause: {reason, stepId}` on the run row in the same conditional put
    as the status and clears it on resume; `activityReader` carries it on `PipelineRunFacts` (dropped when it disagrees
    with the row status); the activity detail sends it while record and node both say waiting. Library 2.385.2
    `703d054b` `workPauseLabel` + card chip / status line, 2.385.5 `d228fd1c` `WorkEntityList statusLabelOf` (the
    Activity list at the narrow panel width). Host `999df5a0` (pane subtitle + banner + card through `workPauseLabel`),
    `a463a490` (pin 2.385.5; since superseded by 2.385.6 `cc4147a4`, which contains it). Order mattered: the host was
    re-pinned before the platform push, because `useWorkGraph` rejects a whole snapshot that has a key its realtime-modules
    does not know. **Live** (run `34ac1fdc`, connor's `audit-deck-2355` = `audit-nfr4-1790136724`, `breakpoints:['write']`):
    frank's API detail `pause {paused_at_breakpoint, write}`; list "run · Paused at write"; pane "Edit audit-deck-2355 ·
    Paused at write", banner "… paused at write", Stop run; owner's resolve 204 → completed +2.9 s, "Wrote v28 of
    audit-deck-2355", **Open presentation at v28**. Shots read: `scratchpad/loop22/01-frank-paused-light.png`,
    `04-frank-final-light.png`, `05-frank-final-dark.png`. **(2) Host cleanup:** the run page and RunsTable import
    `runRefusal` / `refusalNotRetryableReason` from `@connorhoehn/ui-components/pipelines`; the host copy + its test are
    gone (the deletion was swept into WS-D's `1c40bb78` from the shared index; the import switch is `999df5a0`). The
    library's tests cover every host case (each code, wrapped prefix, `403 Forbidden` mid-sentence, category-only,
    unknown nodeId, outage/non-failed/absent run, the reason text) plus retryability `terminal` and `stepRefusal`.
    Typecheck clean; pipelines + work-graph vitest 125 files / 1496 tests. **(3) Skill:** `deck-preview/SKILL.md` step 2
    said the node reads "Waiting" while paused — now "Paused at <stepId>" / "Needs approval", "Running" after resolve.
    **Open:** the pane may show "Waiting" for ~1 s between the resolve and the write step's start (the pause clears
    before the next step projects `running`); loop 21's run "Presentation edit · audit-125-mued3z9u" still reads
    waiting in connor's graph (never resolved or cancelled); the pod's Claude credentials went stale mid-pass
    (`model-failed: claude is not authenticated`) and recovered on their own at 20:07.
87. Pipeline hot lane loop pass, 2026-09-23 ~18:10–18:40 UTC (hourly; event-catalog + platform + gateway; Playwright's
    own chromium; checkpoint `scratchpad/state/activity.md`). **NFR #130 — MQ-only mode no longer darkens checkpoints,
    heartbeats, context patches and LLM token streams.** One lane list, in event-catalog 0.8.0 (`fe5efd6b`, tag
    `event-catalog-v0.8.0`): `isPipelineMqLaneEvent` is platform-api's MQ relay filter (PA `6d56ada`, same behaviour,
    `MAX_BODY_BYTES` now the catalog's `PIPELINE_MQ_MAX_BODY_BYTES`), `isPipelineHotLaneEvent` its complement plus
    bodies over the MQ cap. The gateway (`26faecca`, EC pinned in root + `src/` package.json and locks) always runs its
    Redis relay: `lane=all` as before with `PIPELINE_USE_REDIS_RELAY=true`, `lane=hot` in MQ-only mode. Relayed events
    carry a non-enumerable local-delivery tag, so each replica sends them to its own sockets only while MQ copies keep
    their scope (local with the dc fan-out, cluster without) — once per socket either way; the lanes are disjoint and
    the bridge's id dedupe covers any overlap. Also: the caption relay no longer starts only in relay mode, and
    shutdown now stops the pipeline relay (it stored a promise and checked for a function). Tests: EC 5, PA 6,
    gateway `pipeline-hot-lane.test.ts` 5 (MQ-only ± fan-out on 2 replicas, over-cap body, relay mode unchanged, the
    pre-fix gap); full gateway jest 3,899 pass, 2 fail in `event-catalog-contract.test.js` (31 vs 27 declarations,
    fails on main before this change too). **Live** on probe pipeline `audit-hot-lane-llm` (trigger → `llm`
    claude-haiku-4-5, streaming): relay mode, 1 pod — run `9cfa5002` 23 frames, 2 checkpoints, 11 tokens; MQ-only
    (`PIPELINE_USE_REDIS_RELAY=false` override 18:25:27–~18:33), 1 pod, run `2bf8f664` started from the editor's Run
    button — the browser socket got 2 `pipeline.run.checkpoint` and 21 `pipeline.llm.token`, every type once, and the
    Live output drawer streamed "one, two, three…" (shots read: `l130/live-output-0..2.png`; loop 21 measured 11 of
    13 frames in this mode, both checkpoints missing); MQ-only, 2 pods (`js4cn`/`stcnh`), run `28f65c5a` — each pod's
    socket 35 frames, identical sets, 2 checkpoints, 22 tokens, 0 duplicates; relay mode, 2 pods, run `4817368b` —
    34 each, identical, 0 duplicates. Restored: override removed (pod env `true` from the ConfigMap), replicas 2 → 1,
    :18080 / :13001 200. Recorded steps: the first 1 → 2 scale at 18:30:58 was scaled back to 1 within 4 s by another
    client (field manager `Go-http-client`); the retry at 18:31:20 held. Seen, not fixed: the editor's definition
    storage calls platform without a bearer (it runs as `dev-user`), so a pipeline created with a person's token 404s
    in the editor — the probe pipeline is `dev-user`'s; the Live output drawer puts a light text box on its dark panel.
    NFR #131 renumbered from a second #130 (dispatch takeover, `f774df12`).
86. Shared-viewer disclosure + paused-run loop pass, 2026-09-23 ~17:00–17:30 UTC (hourly; platform only; Playwright's
    own chromium; checkpoint `scratchpad/state/deck-loop.md`). **(1) NFR #125 — a run on a shared deck reaches the
    grant's audience** (platform-api `091bc0b`). Cause: `authorizeWorkGraph` → `selectedTargets` matched the grant's
    listed node ids only, and ids are minted when work happens, so a deck-revise run started after the seed's grant
    (which already held its 250-node cap) could never be in any grant. Fix in the projection's disclosure, not the
    client: `derivedNodeIds` — a grant that names a document covers the revisions `edited` into it, the run that
    `produced` it (from the run or one of its steps) and that run's other steps (`derived-from` the run), at the
    grant's disclosure and still through every source ACL; a grant on a run/conversation derives nothing; the chat a
    run read, its workspace and other decks stay out. Second cause: before its write step a paused run had no edge to
    the deck at all, so the run now declares the deck from its first announcement (`RunWorkGraphPlan.produces` from
    `POST /api/deck/revise-run` → `producesRefs` → `produced` edge). Jest 4 new cases. **Live:** owner starts run
    `6a6e6644` (`breakpoints:['write']`) on connor's seeded Sprint review deck; frank's `GET …/people/dev-connor/graph`
    = connor's for it (run `waiting`/`details`, 4 steps, `produced` → deck); frank's pane (`panel.selectionId=<run
    node>`): "Edit Sprint review · Waiting", work item Sprint review, Inspect / Open run / Stop run; `dev-zed` →
    `WORK_GRAPH_UNAVAILABLE`. Shots read: `scratchpad/loop21/02-frank-pane-paused-light.png`, `04-frank-pane-done-light.png`.
    **(2) NFR #126 — a paused run reads as waiting**: run persistence projects breakpoint / approval-requested →
    `waiting`, approval-recorded (approve) / run-resumed / next step start → `started`, writes the run row; the
    activity reader folds `paused_at_breakpoint` / `awaiting_approval` into `waiting` (was `stopped`). Library
    vocabulary untouched ("Waiting", ⏸ already exists). Live: paused → "Waiting"; owner's
    `POST …/breakpoint/write/resolve` 204 → pane "Running" +9.1 s (the write step's start), run completed +9.8 s, pane
    "Wrote v1 of Sprint review", work item "Sprint review · v1", **Open presentation at v1** — the ppt detail card as the
    owner sees it. Open: a distinct "Paused at write" / "Needs approval" chip needs the reason on the run facts (exact-keyed
    contract in realtime-modules) — recorded on #126. **(3) NFR #129 (new, done)**: the snapshot's 250-node cut was by
    id (a hash); connor's day has ~330 authorized nodes, so even connor's graph lacked the new run by chance; now newest
    `updatedAt` first. **(4) Skill route regression** (read-only, frank): fixture 200 / 5.2 s, preview 200 / 38 ms, 1 + Sources
    = 2 slides; drift fixed in `deck-preview/SKILL.md` step 2 (a run with `breakpoints` sits at `paused_at_breakpoint` /
    `awaiting_approval`; the resolve and cancel routes). Rules: one replica; platform process restarts per `src/` save
    (three groups — the single-batch rule was missed for the first, noted late); own :23113 forward for long POSTs
    (the Tilt :13001 forward closed two 8 s fixture POSTs), killed after; no library or host code touched; runs
    `6b95c397` (model failed at propose: empty subtitle) and `10b1181c` (paused, left) are mine.
85. Activity node-pane loop pass, 2026-09-23 ~17:10–17:30 UTC (hourly; library + host only, gateway and platform-api
    untouched; Playwright's own chromium; checkpoint `scratchpad/state/activity.md`). **(1) NFR #127 — the Active Now
    split no longer scrolls the page** (ui-components `8ea6a3a8` 2.384.3, host pin in this commit). Cause, measured with
    a probe that lists every box below `innerHeight` that no clipping ancestor contains: exactly one element, the read
    receipts' visually-hidden reader list (" by Connor Hoehn", `VISUALLY_HIDDEN_STYLE` = `position: absolute`, 1 px
    tall). The transcript scroller `chat-panel-messages` was not positioned, so the span's containing block was the
    `relative` wrapper OUTSIDE the scroller: it escaped the scroller's clip and sat at its unscrolled static position —
    y=967 at 1640×960 (the 8 px spill) and y=999 at 1280×720 (the "1,000 px floor"). No min-height floor, no margin, and
    not the DM rail (it clips its own overflow; item 84's reading was wrong). Fix at the layer that owns the scroll:
    the scroller is `relative`, the containing block for everything absolutely positioned in the transcript; one
    ChatPanel test pins that the hidden span's nearest positioned ancestor is the scroller (fails without the class;
    212 ChatPanel tests pass). Pin procedure: newest library SHA = mine, `grep` after install = `8ea6a3a8`, shasum of
    `dist/ConversationSurface-DtEVbQ-F.js` installed = worktree (`77783474…`), `tilt trigger frontend-dev` (deployed
    17:18:27Z), served chunk contains `relative scrollbar-none overflow-y-auto` (1). Before → after, `scrollHeight` vs
    `innerHeight`: 1640×960 968 → **960**, 1280×720 1000 → **720**, light and dark. **(2) Visual audit**
    (`visual-audit.mjs --surfaces active-now-split,social-activity --run activity-127`, `4f64…/scratchpad/visual-audit/
    activity-127/`, contact sheet and the 1280×720 split READ): **0 FAIL**, page-scroll 8/8 PASS; the chat column and
    the panel scroll internally, composer on the bottom edge, node pane and "Reference in chat" inside the viewport at
    1280×720. **(3) No hand-rolling re-measure** (frontend/src `.tsx`, tests and comment lines excluded, multi-line tags
    counted this time): bare `<button>`/`<select>`/`<textarea>`/`<style>` **0/0/0/0**, `<input>` **1** — the hidden
    `type="file"` import trigger on the Pipelines directory (`PipelinesPage.tsx:704`, since `acdaecb0`, outside the
    Active Now scope; item 84's regex missed it because the tag opens on its own line — candidate for the library's
    `FileUploadDrop` `inputProps` or a small `FilePickerTrigger`, owned by the Pipelines stream); `style=` **23**, all
    custom-property vars (cursor, selection, presence, board/percent/position vars) or a named vars object. Active Now
    scope: 0 new files, 0 hand-rolled.

84. Activity node-pane loop pass, 2026-09-23 ~16:20–16:55 UTC (hourly; platform + host; Playwright's own chromium;
    checkpoint `scratchpad/state/activity.md`). **(1) NFR #124 — run controls reach the replica that holds the run
    from any replica** (platform `aac8dd9`; its message and code comments say #120, a number the strip-badge row took first). Before: `POST /:runId/cancel` and `…/breakpoint/:stepId/resolve` on the
    replica whose executor did not hold the run were silent no-ops (`PipelineModule.cancelRun` / `resolveBreakpoint`
    ignore an unknown runId) answered as 404 "run not found" / 204, and `…/resume?fromNodeId` threw
    `EntityNotFoundError` for a run another replica ran. Now the approval forwarder's sibling
    (`src/pipeline/run-control-forwarder.ts`, topic `pipeline.controls`, `controls` on the rollup row keyed (runId,
    controlId), the same CAS put; the route half in `src/routes/runControlForwarding.ts`): recorded, published,
    applied once by the holder, **acknowledged on the same topic** and released from the row; the route waits a
    bounded time for the acknowledgement so its 202 says `applied: true/false` (never a silent no-op): 202 applied /
    202 recorded (owner dead — the replica whose `resumeInterruptedRuns` re-enters the run applies a recorded cancel on
    its `pipeline:run:resumed`, a recorded breakpoint resolve when the run pauses at that step) / 404
    `run-not-found` / 409 `run-already-ended`, `run-control-refused` (the holder's own error), `run-not-resumable`
    (no replica ran the failed run any more — the control is released, the answer says to trigger a new run) / 503
    `run-control-forwarding-unavailable`. The local path is unchanged. Jest (`run-control-forwarder.test.ts`, two
    replicas over one pubsub + one table; `pipelineTriggers.test.ts` routes): 1,480 platform tests pass. **Live, two
    platform pods** (A `jbxsd` held `audit-approval-probe` run `f8f59b10` at its gate, B `fc5qv`; own port-forwards
    :23111/:23112): cancel via B → **202 in 45 ms**, `appliedBy` A, `appliedInMs` **1** (Redis pubsub, pod to pod),
    both pods read `cancelled` **182 ms** after the POST; the same Idempotency-Key again → the replayed 202; a fresh
    cancel on A after the end → 409 `run-already-ended`; an unknown run → 404; resume-from-step of failed
    `3f229a30` via B (its executor died with a restart hours ago) → 409 `run-not-resumable` after the 5 s
    acknowledgement window; breakpoint resolve on the ended run → 409. Replicas restored to 1. **(2) The pane offers
    Stop run** (host `5a26dac8`): a live run node's pane (`WorkActivityPaneAction`, library-rendered) gets
    `Stop run` next to `Open run`, gated on `view-run`; the host resolves the run through the same `exchangeAction`
    as Open run (node ids stay opaque), reads the run id off the route the server names
    (`workGraphRunIdOfRoute`), and posts `/api/pipelines/:runId/cancel` with a stable key (`graphApi.cancelRun`);
    the pane shows the stop when the stream reports it. `/api/deck/revise-run` now takes `breakpoints` so a
    deck-revise run can be paused for this. Live (`activity/stoprun.mjs`, connor's own panel, deep-linked
    `panel.selectionKind=node&panel.selectionId=…`, run `d15fb88c` paused at `write` on pod B): pane
    "Running · updates delayed" → **"Stopped" 4,235 ms** after the click, no reload (one LOAD), the list item
    re-sorted to the top as `run · stopped`, all three API endpoints `cancelled`
    (`scratchpad/activity/stoprun/stoprun-before-light.png`, `-after-`). The cancel landed on the holder, so it was
    the local path (200 in 14 ms); the forwarded path is the curl case above. **Found, open:** the new run on the
    seeded Sprint review deck reached connor's graph but **not frank's** (his grant discloses the seeded activities,
    not a run started today on the same deck — NFR #125), so the browser check ran as connor; the graph showed the
    paused run as `running` (with "updates delayed") — the projection has no `paused_at_breakpoint` step (NFR #126).
    **Pane sweep** (`visual-audit.mjs --surfaces active-now-split,social-activity`, both themes, 1640×960 +
    1280×720, `4f64…/scratchpad/visual-audit/activity-1648/`, contact sheet read): the panel, canvas, transcript
    pane, accessible list and chips render as before in both themes; the only FAILs are `page-scroll` on the split
    (4/4): at 1640×960 an 8 px spill from the chat column's read-receipts line (`chat-read-receipts` at y=967),
    at 1280×720 a 1,000 px page floor while the DM rail (`dm-rail-scroll`) overflows its own box — the chat shell
    around the panel, a library layout, not the panel (NFR #127, not fixed here). **(3) No hand-rolling
    re-measure** (frontend/src, tests excluded, comment lines excluded): bare `<button>`/`<input>`/`<select>`/
    `<textarea>`/`<style>` **0/0/0/0/0**; `style=` **9**, all the sanctioned custom-property form (cursor/selection
    vars, comment border vars). No new files in the Active Now scope since item 81; this pass added none.

83. Deck loop pass, 2026-09-23 ~15:55–16:40 UTC (hourly; library + host only, platform untouched; headless
    Playwright as frank at 1640×960 both themes — shots and `report.json` in the session scratchpad `deck83/`,
    every shot named below was read back). **(1) One slide-count rule.** The renderer appends a Sources slide
    (platform id `sources`, `previewSlideIdentity`: preview index past the spec), and the platform already
    counted it everywhere — revision `slideCount` 5, the run card's "of 5", the Active Now pane (from the
    revision), the `.pptx` (v2 of `audit-po-1790176511`: 80,777 B, **5** slide XMLs, filename
    `audit-po-1790176511-v2.pptx` — no count in the name) — while the editor counted the spec ("Slide 1 of
    4") and Present dropped the slide whose SVG it already had. Rule: **the Sources slide is a real slide of
    the deck, shown locked, counted everywhere** (the alternative, "4 slides + sources", would have meant a
    platform change on every count and a `.pptx` that disagrees with its own count). ui-components
    **2.384.1** `4ebde27f`: `PresentationPreviewSlide.generated`/`title`; `Filmstrip generatedItems` — a
    numbered, selectable, locked thumb after the deck's own (lock + "Generated", no handle, no ⋯ menu;
    `-generated-<id>`, `data-generated`); the stage shows the renderer's picture with a one-line note and no
    form; pager, ←/→/Home/End, Present's index, `onSelectedSlideChange`, the read-only view and the footer's
    `slideCount` all walk the whole deck; `selectedGeneratedSlide` names it for the host dock; a stale
    render of a deleted slide is never a locked thumb (only what the host marked); "New slide" while it is
    on the stage inserts after the last of the deck's own; the cap meter stays authored-only ("4 / 40").
    Host: `previewSlidesOf` marks by position against the spec sent (`deckApi.ts`), `presentingRevisions`
    presents it last, the dock takes `stageGenerated` and drops its reference to the whole deck (the chip
    used to keep saying "Slide 1" with Sources on the stage). Live as frank: filmstrip rows
    `title-slide, readiness, open-risks, rollback-plan, sources(generated)`; "Slide 1 of 5" → click Sources →
    "Slide 5 of 5", stage alt "Sources", Next disabled, no notes field, dock placeholder "across the whole
    deck"; Present "slide 5 of 5" with the Sources row in its list; Details "2 revisions · newest v2 · 5
    slides" (`deck-light-1640x960.png`, `deck-dark-sources-selected.png`, `deck-light-present.png`,
    `deck-light-details-open.png`). Skill: "Counting slides" section (`spec.slides.length === slideCount − 1`,
    never author a slide with id `sources`). **(2) The right workbench starts as the mockups' icon rail.**
    It lives in the explorer's `ContextColumn`, not `EditorShell` (REVIEW §3.6), so that is where it folds:
    `ContextColumnPanel.entries` (2.384.1) render one strip icon per part with its own badge and
    `onActivate(panelId, entryId)`; the host's `workbenchEntries` gives task (only while one exists, badged
    while live or failed) · details (the file mark) · comments (**`CommentIcon`, 2.384.2 `dcd14cb0`** — the
    conversation panel already owns `ChatIcon` on the same rail, and `QuoteIcon` tried first read as "55" at
    14px; the two shots that showed "55" were that glyph, not a count), pressing one opens the column on that
    tab (`workbenchTabForEntry`); the default is folded on both surfaces at any width
    (`workbenchPreference.ts`, the `sidebarPreference.ts` pattern, same keys as before so a remembered choice
    still applies — the old rule opened it beside every file ≥ 1280px); open comment threads reach the badge
    and the Comments tab count through the workbench store (`reportOpenComments`, keyed by the page's own id
    straight into the store, not the per-render binding). Measured: column `collapsed` on load for page and
    deck, entries `Details, Comments` (+ `Conversation` panel icon on the page), dock 356..1600 = the whole
    column when folded and 356..1320 beside the open column, `scrollWidth == clientWidth`; press Comments →
    `open`, tab Comments, `documents:column:state = open` remembered (`page-light-1640x960.png`,
    `page-dark-1640x960.png`, `page-light-comments-open.png`). Against the mockups: chevron · file · comment
    at the right edge, dock full width — matches; the page's extra Conversation bubble is the one difference.
    **(3) Regression walk, read-only:** fixture from the release plan as frank `source: model`, 4 spec
    slides, 0 warnings → preview `slideCount 5`, ids `…, 5:sources:Sources`, 4 honest warnings (3 no-notes,
    one-source) → `audit-po-1790176511` v1/v2 both `5 slides`, ids end `/sources` → Present → pane: frank's
    graph shows the run node ("Saved v2 · Slide 4 'Rollback plan' · v1 → v2 · 1 slide changed"); the
    presentation node's count is the revision's `slideCount` by construction (`activityReader.ts:692`) — not
    re-shot. No skill drift beyond the count rule (the cap is 40, not 32). Tests: lib
    PresentationEditorGenerated 7 + ContextColumn.entries 2 (doc-editor + layout 1289 green, root
    export-surface green); host deckApi +2, shell +1, binding +1, workbenchPreference 4, workbenchEntries 3,
    dock +1; full frontend 3854 green with the known `ReviewModeIdentity` failure; `tsc -b --force` clean.
    **Open:** a two-digit strip badge (`Chip xs` at `-right-1 -top-1`) would cover the 14px glyph — no real
    badge showed live; library placement to fix before a page with many open threads makes it visible
    (NFR #120). `:13001` dropped two of four long fixture POSTs at ~3 s (000 with `/health` 200; the third
    landed in 9 s) and headless runs logged `ERR_CONNECTION_REFUSED` on a few platform fetches — the
    supervised forward, not the app; noted, not chased. The dev cluster runs one replica; nothing
    server-side changed this pass.

82. Item 81's two open Active Now defects, 2026-09-23 ~15:20–15:50 UTC (targeted; Playwright's own chromium as
    frank at 1640×960, `panel.max=0`, dark and light run *concurrently*; scripts and logs in `scratchpad/darkcards/`).
    **(1) "10 of 29 cards left the DOM in dark, never in light" — not dark, not the library, not the host.** Counting
    `.react-flow__node` every step while clicking every card, dark alone showed no loss (35/35, no console error, no
    WebGL context loss, `useResolvedBackdropTone` steady at `night`). Re-running the loop's own `sweep.mjs` lost the
    canvas after four clicks, and the instrumented run then crashed with "Execution context was destroyed — navigation":
    the page had **reloaded**. Vite's log names it: `✨ new dependencies optimized: @tiptap/react, amazon-ivs-web-broadcast`
    → `✨ optimized dependencies changed. reloading` (11:23, 11:26, 11:27, 11:28, 11:33 local — once per fresh page after
    every deps-cache reset, and each ui-components re-pin restarts the server: 12 restarts today). Both packages reach
    the browser only through ui-components' lazy chunks (RichChatComposer/TiptapEditor, useHangoutEmbed) and ui-components
    is `optimizeDeps.exclude`d, so the cold scan never sees them; the first pane that imports the chunk makes the
    optimizer add them mid-session and full-reload every open tab ~20–50 s later. With the pane sweep still clicking,
    the reload window reads as 9–10 "vanished before click" cards, and the page that came back sometimes sat on the
    import-analysis overlay (`darkcards/dark-first-loss.png`: "Failed to resolve import @tiptap/pm/transform" from the
    half-rebuilt deps cache). It landed in the dark run twice because the light run before it was what first imported
    the chunk; the optimizer finished ~50 s later, during dark. Reproduced today in dark **and light at the same
    second** (`dark.log`/`light.log`: rf=0 cards=0 at 15:35:05/07 UTC). Fix (this commit, `frontend/vite.config.ts`):
    every third-party package reached only through ui-components' dist is named in `optimizeDeps.include` (@tiptap/react,
    @tiptap/core, @tiptap/extension-mention, @dnd-kit/*, @xterm/*, @xyflow/react, amazon-cognito-identity-js, clsx, cmdk,
    react-router, tailwind-merge, ajv), and `amazon-ivs-web-broadcast` joins `exclude` — the optimizer keys on the
    import name, and excluding only its alias target `@local-ivs/web-broadcast` left the alias name to be discovered.
    Regression test `frontend/src/__tests__/viteOptimizeDeps.test.ts` scans ui-components' and realtime-modules'
    dist for bare imports and fails on any the config does not name (it failed on HEAD's config, passes now). After:
    both themes 35/35 clicks, 0 vanished, one LOAD per page, no "new dependencies" line in Vite's log
    (`darkcards/dark-final.png`, `light-final.png`). A separate in-flight `PipelinesComposerDock.tsx` syntax error
    from another agent made Vite skip its dependency scan entirely for ~2 min ("Failed to run dependency scan") — the
    same reload class from a different door; waited out. **(2) audit-deck-2355's empty document pane** — an ACL cap,
    not the reader: platform `ac80cf9` (NFR #117; a pipeline-written deck has no `channel`, so `authorizeRef` capped
    frank at `summary` and the view only decorates `details` nodes). The pane now shows v15 ready, v1…v15, the slide
    preview and sources (`scratchpad/deck2355/pane-audit-deck-2355-light.png`). Note: the row holds v1…v15; the
    "Saved v22/v24" lines in item 81 are run-node text, not revisions. No ui-components change was needed; the
    dark-cards worktree was removed unused.

79. Activity/scale loop pass, 2026-09-23 ~13:15–13:50 UTC (hourly; Node probes through my own port-forwards
    :23001/:28080 — the supervised :13001 forward restarts itself when its health probe stalls under load, which
    showed as ECONNREFUSED to the probe mid-run; my own Chrome tab as frank for the list check). **(1) NFR #21/#101
    — access re-checks are event-driven.** Before, the gateway asked `/authorize` for every open Active Now stream
    once a second (one per viewer+query after `dddf6126`), ~70–90 ms of platform CPU per distinct viewer per second.
    Platform `fe85999`: the sharing store is wrapped so every committed grant write (create, edit, pause, resume,
    stop) publishes a content-free `{organizationId, personId: owner, reason, grantId, expiresAt}` signal on
    `work-graph.access.changed` — RedisPubSubManager wire format, same channel family as the projection signal;
    whichever replica commits publishes; a failed publish is logged and never fails the write. Gateway `b9631781`:
    the 1 s tick (`revalidateDue`) asks only for streams whose safety time has come (60 s + up to 15 s jitter, per
    stream) or whose grant expiry has passed — the expiry re-check is scheduled from the `expiresAt` that
    `/authorize` reports, so an expired share is cut with no signal at all; the signal re-checks the streams it names
    at once on whichever replica holds them (`revalidateMatching`, scoped by org + person or viewer); a signal that
    lands during a running pass marks the stream and the next tick takes it; a pub/sub subscriber reconnect
    re-checks everything; a client reconnect already re-authorizes on subscribe. Tests: gateway work-graph 136
    (safety window, signal scoping, signal during a pass, expiry from `expiresAt`, extended grant, two replicas on
    one bus where only the pod holding the matching stream asks the platform); platform 4 (wire shape, wrapper,
    failed publish, two replicas — only the committer publishes). **Numbers** (distinct dev identities with
    `"custom:orgId":"dev-org"`, each holding one stream on dev-connor; the seed's audience is 9 people + connor, so
    dev-v10…v24 were registered by one request each and added to both grants' audiences for the 25 run, then the
    seed restored them; one browser tab open throughout): platform CPU idle 91m → 37m; 10 distinct viewers 386m
    (throttled 17.6 s per 20 s) → 74m (2.2 s); 25 distinct viewers 441m (21.4 s) → 105m (1.9 s). Revocation
    (pause both grants → frank's `invalidate`): 746 ms → 88 ms. Expiry (grant `expiresAt` set 70 s ahead → cut):
    873 ms after expiry, no signal involved. **(2) NFR #102 was the same load:** with 10 streams held, a snapshot
    is now 227–496 ms (idle 201–596 ms), platform 38m; the 2.2 s p50 the probe still reports is the subscribe
    ramp (two new subscribers at a time, each a replay + view build), not the held state. **(3) Accessible list
    live** (ui-components 2.375.0, host `5f045974`, 1280×577 as frank): the list shows the two capped activities
    (12 items in two title groups), footer "Showing 2 of 10 activities · Newest work first" + "Show all 10
    activities" (→ 81 items, header "All 10 activities", `panel.max=0`); selecting an item sets
    `aria-current="true"` with the primary ring, opens the node pane, writes `panel.selectionKind/selectionId`, and
    the item sits inside the list's scroll viewport (746–804 within 295–804). The toggle reads "Hide accessible
    list" until a selection opens the pane, then "Show the graph" — by design (the dismissed automatic list). No
    drift found. **(4) No hand-rolling:** bare `button/input/select/textarea/style` 0/0/0/0/0 (the one `<input`
    hit is a comment in `PipelineCard.tsx:207`). **Open:** the seed's grant that I shortened to test expiry could
    not be restored — an expired grant is hidden from `listOwnedGrants` and refuses edits — so the seed recreated
    it (new ids `f7b727b9` current, `36b4a6a9` history; the old `301c45eb` history grant keeps its restored
    audience); membership changes have no signal yet (chat membership is written by the gateway's
    `DdbChatMembershipStore` through realtime-modules) and ride the 60 s safety pass; NFR rows #105–#107.

81. Deck loop pass, 2026-09-23 ~15:05–15:40 UTC (hourly; resumed after the previous agent died on an API limit;
    headless Playwright as frank, never the user's Chrome; shots 1640×960 both themes in the session scratchpad
    `shots-r81/`). **(1) Post-outage fixture bug, fixed:** platform `cc7bfcf` — `liftSlideSubtitles` spread the
    parsed deck and kept a `"subtitle": ""` the model had put on the deck itself, the validator refused it
    ("deck.subtitle: must be a non-empty string when present") and the reader got the *offline* fixture deck for a
    draft the model had actually written (twice in a row after the outage). A blank deck subtitle now reads as a
    missing one (+1 test, 89 in the four deck suites); the running pod carries it (`grep deckRest` in the pod's
    `src` and `dist`), and `POST /api/deck/fixture` from the release plan answers `source: model`, 5 slides, a real
    subtitle, no warnings, in 8.8 s. **(2) The library's own run page now gates a refusal** (open from item 80):
    ui-components `ad9150fe` (2.383.1) — `PipelineRunReplayPage` and `StepThread` render no Retry / Resume for a run
    or step whose category is `Refused` / retryability `terminal` / message carries `<step> <code>: ` (absent, not
    disabled), a `Refused (<code>):` banner/section with the message verbatim and the `refused-not-retryable` chip;
    `runRefusal` / `stepRefusal` / `refusalCodeOf` / `refusalNotRetryableReason` / `REFUSAL_CODES` are exported so
    hosts gate the same way; `usePendingApprovals` logs the URL it actually fetched (`/api/pipelines/approvals
    answered 500` / `answered nothing (request failed)`) instead of the observability dashboard URL it never
    called. Tests: runRefusal 19, StepThread refused 4, approvals log 2, run page refused 5; pipelines suite 1099.
    Built from a detached worktree (the lib's main checkout is another agent's); **not pinned here yet** — the
    composer-strip agent owns the host pin; `ad9150fe2217a3dbcae7178c76f31e8a3278a7c6` is ready for the next pin,
    at which point the host's own `runRefusal.ts` can go. **(3) Regression walk, all green:** fixture → preview (6
    SVGs, the Sources slide appended, one honest warning) → saved through the UI's redesigned dialog (Shape:
    Presentation → From a project document → Release plan; `doc-shape-presentation`, the old
    `type-option-presentation` is gone) as `audit-po-1790176511` = `7fce1fd0-ccff-493d-99e3-53768dad76a0`, v1 in
    8.8 s → `POST /api/deck/revise-run` slide `rollback-plan` "make this slide's title one word shorter" → run
    `4a2f176c` completed in 4.3 s, v2 from v1, check card "Title: 2 → 1 word · Counted in the instruction: 'one word
    shorter'", write card "v2 written · from v1 · 1 slide changed of 5 · Rollback (slide 4)" + fact chip, header
    Completed, no Retry/Resume, Re-run only ✅ → editor byline "Owned by Frank Davis · Titled “Release plan” · Saved
    as v2" → Present: the `presentation-presenting` overlay takes focus, "Slide 1 of 4", → advances, slide 4 reads
    "Rollback" ✅ → v2 `.pptx` 200 (80,777 B, 5 slide XMLs) and all five v2 slide SVGs 200 (fetch only) → Frank's
    Active Now accessible list, newest first: "Presentation edit · make this slide's title one word shorter · run ·
    completed" with "Save the new revision → Check the edit" derived-from ✅. `audit-e2e-1790150600` (`beeca980`):
    no deck-revise run at all between 14:40 and 15:05Z (the last is `cf2341d8` 14:28:39Z, completed; nothing
    interrupted or duplicated for this deck — the three `audit-nf…` rows sharing `startedAt 12:57:14.322Z`, one
    `interrupted`, one whose `completedAt` 04:30Z precedes its start, are the NFR agent's synthetic rows); all 36
    referenced slide SVGs across v1–v9 and the newest `.pptx` (v9, 74,374 B, 4 slide XMLs) answer 200. **Two
    things a future pass should know:** (a) the first `revise-run` on the new deck answered 403 `forbidden` with
    `userId: dev-connor, role: stranger` in the platform log — my token file in the *shared* scratchpad had been
    overwritten by another agent's connor token between two calls; not a bug, but name token files per pass. (b)
    The Details panel reads "5 slides" (the revision's `slideCount`, Sources slide included) while the editor's
    pager says "Slide 1 of 4" (spec slides) — same deck, two counts; cosmetic, noted. Also seen: a transient
    `sidebarSurfaceFor is not defined` pageerror during one dark-theme load (another agent's in-flight
    `sidebarPreference.ts` edit under HMR; gone on the next load) and, at ~15:30Z, the gateway's Tilt resource
    fell to `updateStatus: error` and `:18080` stopped answering mid-pass — the image build fails on another
    agent's in-flight edit (`src/work-graph/subscriptionService.ts(761,88)`: `'access-restored'` is not in the
    `gap | replay-unavailable | source-unavailable | scope-changed` union), so `tilt trigger port-gateway` cannot
    help until that compiles; which is why the node-pane screenshot stops at the accessible list.
    **(4) resolved, 2026-09-23 ~15:38 UTC (NFR #109):** the in-flight edit above was this fix, and the build
    broke because the gateway image installs from `src/package.json`, not the root — re-pinned there by hand
    (realtime-modules 0.89.0 `62d55029`, no `npm install` in `src/`), pod back 15:35Z. Design: the hook's refused
    refetch now sends `subscribe { awaitAccess: 1 }` (no cursor) and keeps listening; the gateway holds a
    content-free wait per socket on the pod that holds it, re-checks it on the same access signal (and the 60 s
    safety pass), and on allow answers `reset-required` / `access-restored` once, so the hook fetches a fresh
    snapshot. Same script, three runs (`activity/p3–p5/pause-*.png`): cut 353 / 310 / 383 ms; back with all 7
    cards and the Cloud terminal pane 1,186 / 1,299 / 964 ms after the resume; "Try again" while paused stays
    unavailable (`p4/pause-2b-try-again-while-paused.png`) and the panel still comes back on its own after the
    resume (1,299 ms). Grants left active (revisions 12 / 26 / 12).
80. Deck loop pass, 2026-09-23 ~13:50–14:35 UTC (hourly; my own Chrome tab as frank, the deck's owner, on
    `audit-e2e-1790150600` / `beeca980`; Playwright shots 1640×960 both themes). **(1) A refusal is terminal, not
    "UnknownError" with a Retry button** (open from item 78). Platform `9a1a491`: `classifyPipelineError` reads the
    step's `<step> <code>: ` token first — `constraint-not-met`, `forbidden`, `revision-conflict`, `invalid-request`
    → category `Refused`, retryability `terminal` (before, `revision-conflict` read as RegistryConflict,
    `invalid-request` as ValidationError, the other two as UnknownError; the token is matched only in that position,
    so a model's "403 Forbidden" mid-sentence stays LLMError). `POST …/resume` and `POST …/retry/<node>` refuse such a
    run with 400, the stored refusal verbatim and "Change the request and start a new run" — resuming would re-check
    the same recorded proposal. ui-components `f7b72024` (2.379.1): the `ErrorCategory` union, RunsTable label,
    ErrorOverlay/errorCategoryTone/attempts tone maps carry `Refused` (caution, not danger: nothing broke). Host
    `f4d3f54b`: `runRefusal()` (`pipelines/utils/runRefusal.ts`, category first, then the message so pre-change rows
    read right); the run page header shows "Failed · Refused · Not retryable" and no "Retry from failure"; the
    failure banner reads "Refused (constraint-not-met):" + the message verbatim + why there is no retry; the step
    tree gets neither `onRetryFromStep` nor `onResumeFromStep`; the runs table hides "Retry from failed";
    ErrorOverlay hides its retry. Outages (503 model unavailable, timeouts, network) keep both. Tests: platform
    classification +2, resume +2, retry +1 (104 in the four suites); host runRefusal 3, run page refused 3 (+ the
    resume suite still 3), lib pipelines 1053. Live: `1e84ef96` → `errorCategory: Refused, retryability: terminal`
    from the API; resume and retry both 400 with the message verbatim; run page both themes ✅ (no Retry/Resume,
    banner verbatim, "Not retryable" chip). **(2) `?as=` takes the first name or the id, never silent.**
    `normalizeDevIdentityParam` / `resolveDevIdentityOverride` in `utils/devIdentityLink.ts`: `frank`, `dev-frank`,
    `Dev-Frank`, `dev-e2e-frank-x` all resolve; `useAuth` uses the resolver; every link builder emits the one form
    (`carryDevIdentity`, `asIdentitySuffix`, the two `workGraphDrilldownPath` callers now go through
    `devIdentityParam`: a tab opened as `?as=dev-frank` links as `?as=frank`). A value naming nobody keeps the tab's
    identity and `AppLayout` renders a warning `Banner` ("Unknown dev identity: `?as=dev-frankk` names nobody, so
    this tab is frank.davis@local.dev. Use a first name — one of alice … hank — or its dev- id"). Tests:
    devIdentityLink 12 (+3), useAuth dev-bypass 3 (+2). Live: `?as=dev-frank` lands as frank.davis@local.dev ✅;
    `?as=dev-frankk` shows the notice ✅. **(3) Regression** via `POST /api/deck/revise-run` as frank (the composer
    dock files are mid-change by another agent, so the composer was not used): slide `gateway-risk` "make this
    slide's title one word shorter" → run `2bdd325c` completed in 14 s, v9 from v8, check card "Title: 3 → 2 words ·
    Counted in the instruction: 'one word shorter'", write card "v9 written · from v8 · 1 slide changed of 4" + fact
    chip + "Shortened title from 'Gateway Change Risk' to 'Gateway Risk' (removed 'Change'). Measured: Title: 3 → 2
    words." ✅; Frank's Active Now pane, accessible list, newest first: "Presentation edit · make this slide's title
    one word shorter · v9 available", and the refused run still reads "The edit did not do what was asked: … Nothing
    was saved." ✅ (the pane shows the run's text, no category — nothing to change there). **(4) Skill:** the
    `?as=` note rewritten (both spellings, the notice) and a refusal note (category, 400 on resume/retry, the test
    ids, "start a new run"). Note for the next pass: the ui-components main checkout was another agent's (ahead 1 /
    behind 1 with an uncommitted CHANGELOG), so 2.379.1 was built and pushed from a detached worktree at origin/main;
    the lib's own `PipelineRunReplayPage`/`StepThread` still offer retry/resume for a refused run — only this host's
    page gates them (open; the host renders its own page). NFR #111 recorded.
81. Activity node-pane loop pass, 2026-09-23 ~14:20–15:20 UTC (hourly; Playwright's own chromium as frank on
    Connor's activity — every node card at the 2-activity default and at All, 1640×960 light and dark, 1280×720
    light, panel and full page; pane clips tiled into contact sheets and read; sweep, actions and pause scripts in
    the loop's scratchpad `activity/`; the colima VM went to low power mid-pass and two other agents' in-flight host
    edits (an import of a not-yet-released `useDocumentToolbarSize`, then a `PipelinesPage.tsx` syntax error) blanked
    the app for a few minutes each — waited out, not worked around). **(1) Panes, before → after.** An input chip
    titled by a deck edit's instruction ran 80 px past the pane's edge (`r2/panel-all-1640x960-light-pane-wg_node_9634821e…png`);
    the Cloud terminal card's accessible name said "running, updates delayed" while its lines and its pane said
    "Running"; WORK-144's pane opened on a blue banner reading "WORK-144" under a header reading "WORK-144", Release
    plan's on "Release plan" over "Release plan · rev 6 · 09:08"; the panel header's "Shared work · newest first"
    truncated to "Sh…" at 1280; a step with no agent line was subtitled by its own title ("Save the new revision ·
    Save the new revision · Shared with you") and a run titled "<pipeline> · <instruction>" had the whole title plus
    "finished" in its banner; a waiting step read "Running" under a banner that said waiting; the probe run
    "audit nfr72 probe · audit nfr72 probe" was doubled at the source. ui-components 2.381.0 `477887ad` (`WorkNodePane`
    takes `live` and says "· updates delayed" (`data-delayed`); the card prints "Updates delayed" under host lines;
    `PaneChip` truncates inside the pane; a banner whose title the header already says promotes its fact or goes;
    the views row is a `@container` and the note shows from `@lg`); host (this commit): `workActivityAgentName` falls
    back to the pipeline half of the title, the subtitle to the kind, "Waiting" for a waiting step, the pane gets
    the view's own liveness; platform `c561375` (`runTitle` names a run once when the instruction is the pipeline's
    name). After: `r3/sheet-*.png` — chips end in an ellipsis inside the pane, "Cloud terminal · Running · updates
    delayed", Release plan's banner is the fact line, no "Sh…" (`r3/panel-default-1280x720-light-overview.png`).
    **(2) Actions** (`a1/`, `a3/`): Open run → the run page; Open presentation → `/documents/…?revision=v2&anchor=slide-N`;
    Open document, Open in Recordings, Reference in chat (chip in the composer, then removed — nothing sent), Inspect
    available v2, pane pager ‹ › (Slide 1 → 2 of 12), Open larger preview (2/12 → 3/12, image loaded) all work; paging
    in the lightbox now moves the pane's pager too (was: pane on slide 2 after the lightbox showed 3; `a3/action-lightbox-next-light.png`).
    Accessible list at 1280 (`a1/list-1280-light.png`, `-selected-`): hint → list takes the region, 25 items in 2
    groups, selecting opens the pane over it. Ripple grid reaches all four corners in light (`a1/ripple-light-*.png`) and
    dark (`r2/panel-default-1640x960-dark-overview.png`). No horizontal overflow; no text under 3:1 contrast in either
    theme (JS-measured per pane). **(3) Full page:** `/social/work-graph/dev-connor?as=frank` said "This work graph
    link is invalid" — a bare link is now today in the reader's own zone; with day/timezone the canvas sat at its
    365 px floor with 96 px of nothing under it (`a1/full-all-light.png`) because `h-full` inside a flex-given row
    neither resolves nor stretches — the view now stretches, canvas 365 → 610 px at 960 tall. **(4) Live update
    under event-driven access** (`p1/pause-*.png`): with the pane open, connor pauses his three grants → frank's panel
    is cut in **680 ms** (second run 214 ms): "Shared work is unavailable · Try again", cards 0, pane closed; +5 s the
    same. Resume → **no recovery in 15 s**: the gateway closes a denied stream and nothing tells the browser access is
    back — NFR #109. "Try again" could not be measured (the second run hit the syntax-error overlay). **(5) No
    hand-rolling:** bare `button/select/textarea` 0/0/0; `<input` 1 (a comment); `style={{` 15, all `--css-var`
    bridges for cursor/board/popover positions (none in work-graph). **Open:** in both dark All runs 10 of 29 cards
    left the DOM mid-sweep (never in light) — likely a live re-layout, unexplained; audit-deck-2355's document pane
    is "Shared work context" + Open document with no revisions though its edits wrote v8…v25 (the projection carries
    no artifact detail for a pipeline-written document — data layer); after the VM recovery the terminal's "Tests
    running" badge and WORK-144's description are gone from frank's view (the middleware's registry, as in item 50b —
    re-seed); "Shared work is unavailable" for a paused share is honest but not specific.

50. ~~Pane live check at 10:20 (loop ccdd649b)~~ — closed 10:50: after the platform fixes and an idempotent
    re-seed, the check shows all four panes (artifact, meeting transcript, agent, Cloud terminal), the agent pane's
    chip and body agree, `PROBLEMS []`. The three stale run cards keep their already-stored uuid-prefixed text (old
    rows; new failures name the pipeline). The findings were: (a) the agent pane's chip says "Running" while its body says "The run failed before it produced a
    revision" (the artifact pane agrees: "v5 failed · v2 is still available"); (b) the Cloud terminal card is gone from
    frank's view of today ("no terminal card") though it rendered at 04:00; (c) three run cards read "Pipeline run" +
    "<uuid>: claude exited 1: Error: Input must be provided either through stdin…" — real failed runs whose step
    reached the `claude` CLI with no prompt, titled by raw id. Traced and fixed in platform-api: (a) `e07b4b8` —
    `buildWorkActivity` already took the failure text from the run record but never corrected the node's stale
    `running` status, so the chip and the banner disagreed; the status/`endedAt` now follow the run. (b) data, not
    code: the aws-agentcore middleware's in-memory compute registry lost today's terminal registration (a middleware
    restart), its `authorize` answers 403 `source-missing`, and the platform ACL fails closed — re-running the
    idempotent seed re-registers it. (c) `05d107e` — `ClaudeCodeLLMClient`/`ClaudeCodeAgentClient` refuse to spawn the
    CLI on an empty rendered prompt with a clear message; `a3fff22` — a run failing before any step no longer bakes
    its own uuid into the error, and `runTitle()` falls back to the pipeline's name.
49. Post-2.353.0 verification of the presentation path (loop 72b7b81c, 09:15, read-only as frank/connor, all
    green): a completed loop's replay shows the deck card inside its step row with a ~590 px slide frame, the pager,
    "Open presentation" → the document route, "Download .pptx" 200, the meeting card and the agenda card listing its
    three items (platform ≥ `3fc2344`); the Active Now Sprint review card's pane and "Open presentation" land on the
    document; the editor's sources picker lists documents and both recordings; `/social/recordings` renders. Refinement
    `c05d9697`: recordings are titled from real row data through a shared helper (`lib/recordingLabel.ts`, 19 tests)
    used by both the picker and the Recordings page — "Call with Frank Davis · Sep 22, 08:30 · 30 min".
44. Deck path audit (loop 72b7b81c, 2026-09-22 ~04:30, curl against the pod as frank): `/api/deck/fixture` from
    today's planning recording and from the release plan both answer `source:'model'` with 7 slides; `/api/deck/preview`
    renders 8 non-empty SVGs (auto-appended Sources slide) with honest warnings; `POST …/revisions` on a fresh id writes a
    real 110,745-byte `.pptx` (row `audit-deck-1790063881`, safe to delete) whose zip carries 8 slide XMLs. Frontend and
    platform `/deck` parsers are the same grammar (`--preview`, `--from transcript|recording|meeting|documents`) and the
    composer hint reads off the registered command, so nothing can drift. `source:'fixture'` surfaces in the preview card
    and the New-document notice. `PresentationEditorPage` wires every 2.351.0 `PresentationEditor` prop. Gap closed:
    `deckApi.ts` had no tests — `05d52c0b` adds 18.
42. ~~`/dashboard` rooms hard-coded empty~~ — closed (`65779904`): wired to the existing `useRooms` hook (`GET /api/rooms`,
    the exact `RoomItem[]` shape); the table shows the six real rooms.
43. ~~Library gaps from ConfigPanel/PipelineEditorPage~~ — closed in 2.351.0: `Tabs stretch`/`itemClassName`,
    `InlinePanel` ref, `Prose`; adopted in `7b02e5c0`, `55c66e98`, `c3ebd10b`.
38. ~~Library gap: compact `BarChart`~~ — shipped in 2.351.0 (`variant="compact"`, `BarChartDatum`, `tone`, `showValues`);
    PipelineMetrics adoption in the re-pin pass.
16. ~~`.pptx` bytes VM-local under Tilt~~ — closed 05:45 (`8461326`): the `.pptx` is mirrored into the DDB blob store
    and read configured-store first, durable copy second; the 21st's Sprint review v1 re-rendered with the mirror
    downloads from inside the pod (200, 89,658 bytes). The Tilt hostPath still resolves inside the colima VM (kept as
    a note for real deployments: give the fs store a PVC).
15. Slide bytes are not durable: the `--decks` seed's per-slide SVGs vanished with the pod while the inlined cover
    survived, and nothing landed in the Tilt hostPath `.tilt-pipeline-images` — the deck store writes elsewhere.
    Fix in progress: per-slide SVG inlined on the row (primary read path), blobs through the configured
    `IMAGE_BLOB_DIR`, reader tolerant of missing bytes (`a640c41`).
14. Loop: a `kind:'deck'` step is a single agent node; the draft `DeckSpec` → `deck` render expansion, the
    pre-task budget guard (stop at ≥90% before starting a task), and `produced[]` on the summary are in
    progress.
6. ~~Meeting/agenda step kinds~~ — closed 08:40: real handlers (`0f31a7e`, `81af68e`, `bbf993c`), the scheduled room
   projects and is authorized for its creator/roster (`1132626`, `12cfa77`, `79124c5`); verified end to end. Nits in
   flight: frame the room under the loop's effort; fill its detail lines.
