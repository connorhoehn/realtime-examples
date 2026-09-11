# Epic: Prove the chat-command platform is pluggable from the outside

**Assessed 2026-09-10.** The extension points shipped 2026-09-09/10 (chat-command registry,
side panels, graph/run panels, run-status hook, server plugin loader) are unit-tested but
**no adopter-facing example exercises them**. The only module that proves an extension
point from the adopter's side is `platform-api/plugins/example-org-graph.js` (loaded by
`src/chat/__tests__/chatCommandPlugin.test.ts`), and it cannot run in a deployed image.

## Where the example modules stand

| Module | Purpose | State |
|---|---|---|
| `examples/adopter-quickstart` | gateway-only compose + a `useChat` snippet | 2026-08-16; no code, no platform-api, unversioned deps — chat commands unreachable |
| `examples/crds` | operator → channel smoke CR | fine for its purpose; unrelated to chat commands |
| `ui-components/src/integrations/realtime-modules` (embed path) | `Wrapped*` composites for embedders | no `commands`/`renderers`/run-status pass-through; embedders must copy ~15 wiring concerns from `frontend/src/pages/MessagesPage.tsx` |
| `ui-components/demo`, stories | showcase | no page/story for `ChatCommandProvider`, `ChatSidePanel`, `AgentRunCard`, `RunSummaryPanel`, graph panel |
| `realtime-modules` docs/demo | consumer docs | `client/pipelines` (`usePipelineRunStatus`, review/approve) undocumented; no pipelines demo |
| `platform-api/plugins` | server plugin contract + `example-org-graph` | current and unit-tested; `plugins/` not in the Docker image; `CHAT_COMMAND_PLUGINS` set nowhere |
| `e2e/` | Playwright | no adopter/embed spec; nothing hits `/api/chat/commands` or `?panel=` |
| pins | frontend uic 2.245.0 / rm 0.45.8 (current); backend rm 0.45.1, DC 0.45.5 (behind); `docs/guides/build-an-app.md` pins rm ^0.7 / uic ^2.4 (stale) | drift |

## Stories (one line each, ranked)

1. Copy `plugins/` into the platform-api image and `package.json` `files` so `CHAT_COMMAND_PLUGINS=./plugins/example-org-graph` resolves outside a source checkout.
2. Set `CHAT_COMMAND_PLUGINS=./plugins/example-org-graph` in compose, Tilt and the k8s platform-api env so the shipped plugin loads in every local stack.
3. Add `e2e/tests/chat/chat-command-plugin.spec.ts`: `/graph platform team` → card → `?panel=graph:org-graph:<runId>` renders the graph.
4. Extract MessagesPage's command/side-panel/run-status wiring into `ConversationChatProviders` + `useConversationChatWiring` an embedder mounts in one line.
5. Add run-status binding to the embed path (`WrappedChatPanel` `runStatus` / `WrappedRunStatus`) so embedded chats get live run cards without copying `useAgentRunStatus`.
6. Pass `commands`, `renderers`, `onOpenResult`, `onOpenRun`, `onReviewRun`, `localMessages` through `WrappedConversationSurface` and `WrappedChatPanel`.
7. Build a runnable `examples/chat-command-plugin/` adopter app pinned to uic 2.245.0 / rm 0.45.8 that registers one client command and one panel kind under nested providers, with `typecheck` + `build` scripts.
8. Add platform-api (and its deps) to `docker-compose.adopter.yml` plus a "your first slash command" section in the quickstart README.
9. Document `@connorhoehn/realtime-modules/client/pipelines` for adopters: `docs/recipes/pipelines.md`, a README subpath row, a USAGE-PATTERNS section.
10. Add a `PipelineRunDemo` page to the realtime-modules demo driving `usePipelineRunStatus` + `reviewPipelineRun` / `approvePipelineRun`.
11. Add a ui-components demo page and stories for `ChatCommandProvider`, `ChatSidePanel`, `AgentRunCard`, `RunSummaryPanel`, `createGraphPanelRenderer`.
12. Rewrite `docs/guides/build-an-app.md`: current pins and a chat-commands section linking `docs/chat-command-plugins.md`.
13. Refresh `ui-components/docs/integrations-realtime-modules.md` and `consumer-adoption.md` for the command/side-panel/run surface and settle one package specifier (`@connorhoehn` vs `@connorhoehnslalom`).
14. Bump the backend pins (`realtime-examples/package.json`): rm 0.45.1 → 0.45.8, distributed-core 0.45.5 → 0.45.8.
15. Delete the orphaned JSDoc left in `frontend/src/hooks/useDocumentTransform.ts` when `.transform` was removed.

Stories 1–3 make the one existing example real; 4–6 make embedding a one-liner; 7–8 give
adopters a runnable starting point; 9–13 are documentation and showcase; 14–15 are hygiene.
