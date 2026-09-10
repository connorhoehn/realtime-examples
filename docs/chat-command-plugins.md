# Chat-command plugins — the end-to-end contract

A slash command typed in a conversation (`/search kubernetes experts`) becomes a pipeline run on
platform-api, a live card in the thread, and something the card opens (a side panel, a document, a link).
An embedding project adds its own commands on BOTH sides without editing either library or platform-api.
Client details: `ui-components/src/components/social/CHAT_COMMANDS.md`. Server details: `platform-api/plugins/README.md`.

## Server — platform-api

**Register a command.** `registerChatCommandPipeline(def)` (`src/chat/chatCommandRegistry.ts`) takes
`{ trigger, pipelineId, description, requires?, prepare?, buildDefinition, triggerPayload, card?, postCard? }`.
`requires` (`document`, `argument`, `argumentText`, `extra: [...]`) is validated before anything runs and is
what the composer reads to know what the command needs.

**Ship it as a plugin.** A module exporting `{ name, setup(ctx) }` (default export or `plugin`); `ctx` has
`registerCommand`, `registerStepHandlers` (custom step kinds), `registerSystemPipeline`, `registerPanelDataProvider`
and `log`. Name it in `CHAT_COMMAND_PLUGINS` (comma-separated; a package name or a path relative to the platform-api
root) and it is loaded at boot by `loadChatCommandPlugins`; failures are logged and skipped. All four registries are
live — the step-handler Map is the one distributed-core's `PipelineModule` dispatches from, by reference — so load
order does not matter. The platform's own `/search` (`src/chat/plugins/peopleSearch.ts`, plugin `people-search`)
goes through the same loader.

**Routes.**
- `GET /api/chat/commands` → `{ commands: [{ trigger, pipelineId, description, requires? }] }`. The app reads this and
  offers every trigger it does not already spell in the composer (`frontend/src/chat/commands/serverCommands.ts`) —
  a server-only plugin needs NO client code.
- `POST /api/chat/commands/:trigger/run` body `{ channel, text, argumentText?, argument?, documentId?, extra?,
  requestedByName?, clientPostsCard? }` → `202 { runId, pipelineId, card }`. `card` is
  `{ kind: 'agent-run', command, instruction, runId, pipelineId, ...def.card(input) }`.
- `GET /api/pipelines/:pipelineId/runs/:runId` → the run with `result` lifted to the top level when the final
  context carries one.
- `GET /api/chat/panels/:kind/:id` → what a `panel` result shows: a registered panel data provider for `kind`
  first, else the run's final `panelData` (id `<pipelineId>:<runId>` so the run is found after a restart).

**The `result` convention** (`src/pipeline/runResult.ts`). A step returns
`{ status: 'completed', output: { result } }` with one of
`{ kind: 'panel', panel: { kind, id, title?, params? } }` · `{ kind: 'document', documentId }` · `{ kind: 'link', href, label }`.
Outputs merge into the run context; the run endpoint lifts it; the card's Open uses it.

**One card per run.** The client that starts a run posts the returned `card` itself and sends
`clientPostsCard: true`; the dispatcher merges it into the trigger payload, and `postRunCardToChannel`
(`src/documents/chatRunCard.ts`) skips posting when a step passes `context: ctx` carrying it — the step still gets
`runCardMetadata(...)` back. Runs started by API callers omit the flag and the step's card is the only one.

## Client — `@connorhoehn/ui-components` + `@connorhoehn/realtime-modules`

- `ChatCommandProvider` / `useRegisterChatCommands` (`ui-components/social`): a `ChatCommand` is
  `{ trigger, label, hint?, scope, run(ctx) }`; providers nest and merge, later wins by trigger.
- `ChatCommandOutcome`, what `run` returns:
  `{ kind: 'run', runId, pipelineId, card }` (the host posts the agent-run message) ·
  `{ kind: 'panel', panel }` (opened immediately) · `{ kind: 'message', text, metadata? }` · `{ kind: 'none' }`.
- `ChatSidePanelProvider` (`social`) + `createGraphPanelRenderer({ load, onOpenPerson, onMessagePerson })` (`graph`):
  a renderer per panel `kind`; `load(panel)` fetches `GET /api/chat/panels/:kind/:id`. Graph data is either
  `{ title?, people: [{ id, name, title?, avatarUrl?, tags?, score? }], query }` or `{ title?, nodes, edges }`.
- `usePipelineRunStatus(runId, pipelineId)` (`realtime-modules/client/pipelines`): live step status for the card,
  and the lifted `result` when the run is done.
- `ChatPanel onOpenResult={(r) => r.kind === 'panel' && sidePanel.open(r.panel)}` wires the card to the panel.

## `/search`, wired both ways

Server (`platform-api/src/chat/plugins/peopleSearch.ts`): `/search` → pipeline `people-search`
(`trigger → people:search → people:publish`). `people:search` ranks profiles against the query terms and returns
`panelData: { title, people, query }` plus `result: { kind: 'panel', panel: { kind: 'graph', id: 'people-search:<runId>' } }`;
`people:publish` posts the card unless `clientPostsCard` is set. No panel provider — the panels route serves the run.

Client: nothing bespoke. The app lists `/search` from `GET /api/chat/commands`, runs it through
`POST /api/chat/commands/search/run` with `clientPostsCard: true`, posts the card, polls with `usePipelineRunStatus`,
and the `graph` renderer loads `/api/chat/panels/graph/people-search:<runId>`. A richer client command (argument
menus, a minted title) is added with `useRegisterChatCommands([...])` under the same trigger; the app's vocabulary wins.

External example: `platform-api/plugins/example-org-graph.js` (`/graph <query>` → `org:graph` step → `graph` panel served
by its own provider), enabled with `CHAT_COMMAND_PLUGINS=./plugins/example-org-graph`.

## Two rules

1. **Every write into a document goes through `document:apply`.** A command that changes a page (`/doc`, `/summarize`,
   `/transform`) plans, then applies through the shared `document:apply` step as a collaborator — never by writing the
   document store directly, so suggestions, presence and history stay one path.
2. **Cards are the one `agent-run` metadata.** The message a run leaves in the thread is
   `{ kind: 'agent-run', command, instruction, runId, pipelineId, ...extra }` — no second shape, no per-command card
   component. Anything a card should open is expressed as `result`.
