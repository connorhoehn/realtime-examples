# Changelog

## 0.2.16 — 2026-12-01

### Changed
- Pins move in the root, `src/` and `cell-router/`: event-catalog 0.10.7 to 0.10.9 (2b7bcc30), service-runtime 0.7.3 to 0.8.1 (b4dcec13), distributed-core 0.51.2 to 0.52.0 (db7d7299). The vendored realtime-modules 0.148.0 archive is unchanged. No code change.

## 0.2.15 — 2026-12-01

### Security
- **The gateway seats no interview guest.** A candidate joining an interview has no account; the portal's own gateway seats them in one interview after the lead admits them and filters its call chat. This gateway knows neither, so it refuses a guest everywhere instead of filtering. A guest is any one of: a `sub` (or `?userId=` on the dev path) starting with `guest:`, `role: "interview-guest"`, or a `guest` claim that is an object (`src/middleware/interview-guest.ts`). Both auth paths, and the document-grant path, mark such a context `guest: true` with no admin, no channels and no `?roles=`; `validateToken` then refuses it with the ordinary 401 `AUTH_FAILED` ("This gateway does not seat interview guests"), which covers the WebSocket upgrade and every bearer HTTP route (chat conversations, history, pins, DM groups, presence snapshot, active calls, uploads, capability reads). `routerChannelDenial` and `checkChannelPermission` also refuse a guest context every channel, ahead of the presence, activity-feed, `public:` and admin shortcuts. Staff tokens are unchanged.
- **A guest's document grant is refused in a frame too.** The upgrade already refused a grant naming a guest, but a seated socket could still present one in a frame (doc-work's `documentGrant`), and `authorizeDocumentTokenOperation` honoured it for read and edit. It now refuses any grant whose claims or subject name an interview guest, the same rule as the upgrade.

### Tests
- `test/interview-guest-refusal.test.js`: the three guest signs, the dev path (guest token, `?userId=guest:x` with `?roles=`/`?org=`), a verified guest token, the browser-route request shape, a guest context against huddle, presence, its own activity feed and wrapped channels, and staff behaviour pinned on each.
- `test/interview-guest-document-grant.test.js`: a guest grant (a `guest:` subject, or a staff-looking subject with the guest role, roles list or claim object) is refused at the upgrade on `document-grant-v1` and as an EdDSA bearer, and refused read and edit in a frame; a staff grant is unchanged.
- `test/interview-guest-isolation.test.js`: two sockets at a real upgrade (the real `validateToken` behind a `ws` server on an ephemeral port): the guest gets 401 before any frame and staff are seated and allowed an `orgiq:huddle:` channel, on the SKIP_AUTH and the verified path; a signed token with a staff-looking subject and the guest role, roles entry or claim object is refused; the HMAC chat history route answers 401 to a guest bearer and to no credential when a secret is set, 503 with neither secret nor opt-in, and is open to anyone only under `SERVICE_AUTH_DEV_OPEN` with `INSECURE_DEV_MODE` (refused in production and at boot).
- `test/bearer-routes-validate-token.test.js`: a judge over `server.ts` and `api-routes.ts`. Every handler the HTTP dispatcher calls must be listed as bearer, open or webhook; every bearer handler, and every method that reads an Authorization header, authenticates through `validateToken` and answers its status; the upgrade calls it before seating; the `/api/` family's one bearer read goes to `_authBrowserRoute`.
- `test/integration/interview-guest-social-profile.test.js`: the same two-socket and HTTP checks against a running gateway on the portal's `social` profile; skipped unless `H6_SOCIAL_GATEWAY_URL` names a loopback URL.

## 0.2.14 — 2026-11-11

### Changed
- **ui-components 2.522.0** (replaces 2.521.0 in `frontend/`, the vendored tarball and its README): call-control accessibility. A control disabled with a reason (your mic, camera and share while view-only, on the floating widget, the docked `MediaControlsBar` and the shelf `CallDock`) stays in the tab order, draws a focus ring, and shows the reason in the library tooltip on hover and keyboard focus. The camera-off dock tile is dark in dark mode with a readable name; `CallNoticePill` wraps; roster rows keep the name and "(you)" by folding the View only chip to its eye; the side panel's tabs fold into "More" instead of being cut at the ✕.
- The hangout roster beside the tiles no longer forces `!w-48`; the library's row layout fits the default width.
- The view-only notice carries the host's reason as written plus "You can still watch and listen." (it was shortened because the pill could only show one line).

### Tests
- Held controls are found by their accessible description (the reason), not a native `title`, which the library no longer sets; the shelf dock's held Share is `aria-disabled` rather than natively disabled.

## 0.2.13 — 2026-11-10

### Changed
- **ui-components 2.521.0** (replaces 2.509.0 in `frontend/`, the vendored tarball and its README) and **realtime-modules 0.148.0** (replaces 0.147.1 in the root, `src/` and `frontend/` pins, the two vendored tarballs and their READMEs). The twelve ui-components versions between needed no code change here: typecheck, lint and the frontend suite were green on the bump alone. realtime-modules 0.148 changes only `./client/video`, which the gateway does not import.
- **Publish control on the library's surfaces.** The hangout host's "Who can publish" footer menu is gone: each other person's People row has a ⋯ (`RosterPanel rowMenu`) with "Make view only" / "Allow to publish", confirmed and toasted as before. A view-only participant reads "View only" on roster rows and carries the eye on every tile (`HangoutLayout`, `CallTileRow`, the shelf's `CallDock`, the audio strip and `CallWidget`). While you may not publish, mic, camera and share are disabled with the reason ("The host made you view-only" / "You joined as a viewer") on `MediaControlsBar`, the shelf `CallDock` and the floating `CallWidget` (which used to ignore the press silently).
- **Document calls** use realtime-modules' publish control: the media session reports `canPublish`, `publishRevoked`, `publishRevokedReason`, `startPublishing` and each member's `publishRevoked` / `attributes`; the controller tells you when the host revokes or grants and offers "Turn on camera and mic" in the dock (never automatic; the mic and camera buttons start publishing after a grant); the dock's controls are disabled with the reason; people rows and tiles show View only; the host's row ⋯ calls `useDocumentCall` `revokePublish` / `grantPublish`, and a 403 removes it.
- **Hangout demo** (`/hangout-demo`, realtime-modules `useLVSHangout`): view-only controls with the reason, the revoke / grant notice with "Turn on camera and mic", view-only tiles through `WrappedLVSHangoutLayout accessFor`, and a kicked or refused stage (`terminated`) replaces the stage with why.

### Tests
- `HangoutOverlay.view-only.test.tsx` (real CallWidget, MediaControlsBar, CallTileRow, CallDock), the host row menu in `HangoutOverlay.publish-control.test.tsx` (real RosterPanel; confirm, cancel, 403), `documentCallPublishControl.test.tsx` (the real controller, dock and side panel over a stand-in `useDocumentCall`), `HangoutDemoPage.publish-control.test.tsx`, and view-only people rows in `documentCallModel.test.ts`.

## 0.2.12 — 2026-11-09

### Fixed
- **realtime-modules 0.147.1** (replaces 0.147.0 in the root, `src/` and `frontend/` pins, the two vendored tarballs and their READMEs). 0.147.0's `./proxy-client` required the Node-only service-runtime package at load time, which blanks any browser app that imports it; 0.147.1 loads it only when a signing secret is configured and adds a browser-bundle guard over every client-facing subpath. The frontend production build carries no `async_hooks` or service-runtime code. No code change here.

## 0.2.11 — 2026-11-09

### Changed
- **realtime-modules 0.147.0** (replaces 0.146.3 in the root, `src/` and `frontend/` pins, the two vendored tarballs and their READMEs). 0.147 makes every authorization hook required at construction.
- **`NotificationService` gets real hooks.** New `src/realtime-fanout/notification/access.ts`: `authorize(clientId, action)` admits only the three inbox actions for a connection with an authenticated user; `admit(userId, record)` is asked fresh for every record and withholds one that names a channel owned by another organisation (or, with real auth in force, one owned by any organisation for an org-less user), using the same `deriveChannelOrg` rule as `checkChannelPermission`. A recipient with no connection on this replica cannot be judged for an org-owned record, so it is withheld from that delivery and stays stored.
- Every other service the gateway builds already passed its hook or a router that enforces: the router's `checkChannel` (and `hasChannelAuthorize`) cover rooms, presence, uploads and documents; `CallService` has `config.authorize`; cursor and reactions have `authorizeChannel`; documents have `authz`; chat takes the sender from `identityResolver`.

### Tests
- Fake routers and harnesses that are not about authorization now pass `checkChannel`, `identityResolver`, or `insecureAllowAll: true` (tests only, never `src/`). The router-check test now asserts `RoomService` throws over a router without `checkChannel`. New `test/realtime-fanout/notification/access.test.ts` covers both hooks and a `NotificationService` built with them.

## 0.2.10 — 2026-11-08

### Changed
- event-catalog pin moves from 0.8.4 to 0.10.7 (a045aca3), whose client signs audience-bound service auth; root and `src/` lockfiles follow. No code change.

## 0.2.9 — 2026-11-07

### Changed
- ui-components consumed under its real name `@connorhoehn/ui-components` 2.509.0; the alias is gone.

## 0.2.8 — 2026-11-07

### Changed
- **Body-only envelopes refused; callers sign request-bound.** The service-auth guard (`src/middleware/service-auth-guard.ts`) now passes `legacyBodyOnly: false` to service-runtime's `requireServiceAuthRawHttp`, so `/internal/postmortem`, `POST /api/notify` and every HMAC route under `/api/*` (channel publish, presence, chat/activity history, activity DLQ, capability and feature-flag reads) accept only the 0.7 request-bound envelope: `createServiceRequestHeaders` / `signServiceRequest` with audience `realtime-gateway`, bound to the method, the exact path-and-query and the body. A `signEnvelope(body, …)` header now answers 401 `SERVICE_AUTH_INVALID`. The dev-open posture still maps to `disabled`. No caller in platform-api, aws-agentcore or this repo signs into these routes today; the default allow-lists (`orchestrator`, `orgiq-middleware`, `platform-api`) are unchanged.
- **The local service-auth secret is 40 bytes.** `local-dev-service-auth-secret` (29 bytes) was below service-runtime 0.7's 32-byte minimum, so the guard threw on every guarded route under Tilt/Helm. The literal is now `local-dev-service-auth-secret-0123456789` in `k8s/helm/realtime-examples/values.yaml` (gateway and platform-api), the Tiltfile's middleware launch, and the three seed scripts' defaults.

### Tests
- The api-routes suites sign with `signServiceRequest` (or a hand-rolled request-bound MAC for stale/future timestamps) and each gains a body-only refusal case; `test/service-auth-guard.test.js` round-trips request-bound envelopes for `POST /api/notify`, `GET /internal/postmortem` and channel publish, and refuses body-only and wrong-audience ones.

## 0.2.7 — 2026-11-07

### Changed
- **One flag opens every dev shortcut.** `INSECURE_DEV_MODE=true` (with `NODE_ENV` not `production`) is the only thing that may open a security default. `skip-auth-guard.ts` exports `insecureDevMode()` (from service-runtime 0.7.3), `skipAuthEnabled()` and `serviceAuthDevOpen()`; every raw `SKIP_AUTH` and `SERVICE_AUTH_DEV_OPEN` read in `src/` goes through them. `SKIP_AUTH`, `SERVICE_AUTH_DEV_OPEN`, `WSG_ORG_GATE_ENFORCE=false`, `WSG_ACCEPT_QUERY_SESSION_TOKEN=true` and `ALLOWED_ORIGINS=*` set without the flag refuse to boot (the message names the variable and the flag); with it they work as before. `SKIP_AUTH` keeps its loopback-bind rule.
- **NODE_ENV-only defaults are closed.** An unset `NODE_ENV` now counts as production for: the empty `ALLOWED_ORIGINS` localhost fallback and `*` (`edge-policy.ts`), the approval default-allow (`approval-authz.ts`), the document-grant requirement on document paths (`document-grant-policy.ts`, `server.ts` upload scoping), `CALL_POLICY_URL` unset (calls are denied unless in dev mode), and `redisRequired` in the readiness probe. The gateway logs one loud line at start-up when the flag is on and `/health` readiness details report `insecureDevMode`.
- **service-runtime 0.4.0 -> 0.7.3** (root and `src/`, lock files regenerated). 0.7.0 changed the internal-route gate: the gateway now passes `audience: 'realtime-gateway'` and `legacyBodyOnly: true`, maps the dev-open posture onto `disabled`, and 401s are the generic `SERVICE_AUTH_INVALID`. Secrets must be at least 32 bytes; a replayed header on a mutating route is refused. Callers must move to `signServiceRequest` before the legacy flag goes in 0.8.0.
- **`ENV NODE_ENV=production` in the Dockerfile**, and `values-eks-discovery.yaml` / `values-eks-shape2.yaml` set `NODE_ENV: production`. Local compose files, `npm run dev*`, and the Tilt/local Helm overlays already carry `INSECURE_DEV_MODE=true`.
- `oncall-cli` removed from the default service allow-lists (`SERVICE_AUTH_ALLOWED_SERVICES` unset): it was allow-listed in three places and defined nowhere, so any secret holder could present as it.

### Tests
- The unit suite runs with `INSECURE_DEV_MODE=true` (`test/jest.setup.js`); new `test/one-flag-dev-convention.test.ts` and extensions to the service-auth, approval, org-boundary and document-grant suites cover each shortcut being ignored without it. Test secrets lengthened to 32 bytes; assertions on the old 401 `code`/`reason` and on shutdown-hook exit codes follow the 0.7.x behaviour.

## 0.2.6 — 2026-11-07

### Changed
- **distributed-core 0.51.2 and realtime-modules 0.146.3.** distributed-core moves from `682b71a9` (root, `src/`) and `edcf6912` (`cell-router/`) to the full sha `5ff83f5c`. 0.51.1 shipped a stale `dist/` (0.50.1 code); 0.51.2 carries the real 0.51.x behaviour. realtime-modules 0.146.3 is vendored as an `npm pack` tarball in `src/vendor` and `frontend/vendor` (0.146.2 archives removed). No code changes needed.

## 0.2.5 — 2026-11-07

### Changed
- **distributed-core 0.51.1 and realtime-modules 0.146.2.** distributed-core moves from `52d1bb77` to `682b71a9` (root and `src/`): every cluster message is signed when cluster keys are configured, and a bare cluster refuses unsigned messages on a public bind. Every node of a secured cluster must run 0.51.1. realtime-modules is vendored from `0.146.0` to `0.146.2` (`src/vendor`, `frontend/vendor`).
- **CDK packages are dev dependencies.** `aws-cdk-lib` and the `@aws-cdk/*` packages moved from `dependencies` to `devDependencies` in the root `package.json`; only `lib/`, `bin/` and tests import them, the gateway image installs from `src/package.json`.

## 0.2.4 — 2026-11-07

### Fixed
- **The api-routes suites are green again** (48 tests in `test/server/api-routes*.test.js` and `test/realtime-fanout/api-routes.test.js`). 0.2.1 (`0599d03d`) made `dispatchApiRoute` call `applySecurityHeaders`, which uses `res.setHeader`; those suites' stub responses had no `setHeader` (the correlation-id line beside it guards with `?.` for exactly that reason), so every dispatch threw. The stubs now implement `setHeader` like a real `ServerResponse`, and one dispatch test asserts the security headers are set on a refusal.

### Changed
- **`values-multinode.yaml` is a local overlay again.** The 0.2.3 `REPLACE_ME` placeholders (and `TRUSTED_PROXY_HOPS`) are gone from it; it sets the same explicit dev mode as `values-tilt-dev.yaml` (`NODE_ENV: development`, `SKIP_AUTH`, `INSECURE_DEV_MODE`, `INSECURE_DEV_MODE_ALLOW_NETWORK_BIND`), so a local/colima multi-node run starts out of the box. The EKS, cell and production overlays keep their placeholders.
- **Group DMs work end to end in the frontend.** `MessagesPage` records a group too large for its member-addressed name through `POST /api/chat/dm-groups` (`useConversations().createDmGroup`, `createDmGroupRequest`) before opening it, from the new-chat picker and from a `?dm=` link alike; a refusal is shown in the picker (or as the link refusal) and nothing opens. It used to refuse such groups outright.

## 0.2.3 — 2026-11-07

Gateway follow-ups to realtime-modules 0.146.0 (aws-agentcore `docs/next-steps.md`, section 9, decisions 2 and 10).

### Changed
- **Hashed group DMs work again.** `POST /api/chat/dm-groups` `{ members }` (bearer JWT; the caller is always a member) answers the canonical channel and, for a group named by a hash (`chat:dmg:<hash>`), records the member list as chat-conversations rows (`peers`). The chat service's and call service's `resolveDmGroupMembers` answer from that list (`src/realtime-fanout/chat/dm-groups.ts`); a list only counts when it hashes to the channel, so a pin/mute row cannot widen a group, and a group created before this has no list and stays refused. Replicas learn a group from the create announcement, from a connecting member's conversations, or by reading the rows after a refused miss. The DM hooks now receive a hashed group's members, so its messages reach the conversations index and the members' notifications; chat history and pins over HTTP check hashed-group membership too. The frontend still refuses to open a hashed group (`MessagesPage.tsx` `handlePick`) until it calls the new route.
- **Ambient invites for the shared hangout only.** The gateway's `CallService` takes `ambientInviteLobbies` (from `CALL_AMBIENT_INVITE_LOBBIES`, default `global-hangout`; `""` = none): an untargeted invite on a listed lobby rings everyone as before 0.146.0, and on any other lobby (ad-hoc, `room:` walk-ins, DMs) it is refused with the library's `untargeted-invite` error. With `CALL_POLICY_URL` set, `canCall` still needs `CALL_BROADCAST_ALLOWED=true` for any untargeted invite.
- **The router answers `checkChannel`** (`MessageRouter.checkChannel` / `hasChannelAuthorize`, rule in `src/middleware/router-channel-access.ts`). `presence:*` is open to any authenticated socket and the socket's own activity feed is readable; every other channel goes through `checkChannelPermission` (org gate, pipeline and document rules, admin, then the JWT `channels` claim), with `reactions:` / `cursor:` judged on the channel they wrap. Rooms, documents, chat sends, reactions, cursors and activity history in realtime-modules now get a real answer instead of a blind router, and RoomService / CRDTService no longer log "the router has no checkChannel". **Behaviour change:** a non-admin socket now needs the claim for `room:` actions and document channels too (it already needed it to subscribe or chat there); a refusal sends `AUTHZ_CHANNEL_DENIED` unless the caller asked silently.
- **Sockets close when their token expires.** The verified token's `exp` (Cognito ID token or document grant) rides in the socket's user context, and the ws handler closes the socket with `4001 TOKEN_EXPIRED` once `exp` plus a grace (`WS_TOKEN_EXPIRY_GRACE_MS`, default 30 s) has passed, after an `AUTH_TOKEN_EXPIRED` error frame the frontend already answers with a token refresh (`src/core/token-expiry.ts`). SKIP_AUTH identities carry no `exp` and are not closed.
- **At most 200 channels per socket** (`WS_MAX_CHANNELS_PER_SOCKET`, or the router's `maxChannelsPerClient` option). `MessageRouter.subscribeToChannel` refuses one more with a `CHANNEL_LIMIT` error frame; re-subscribing a held channel does not count.
- **Production overlays fail loudly.** `values-eks-discovery`, `values-eks-shape2`, `values-cell-a`, `values-cell-b`, `values-multinode` and `values-production` set `COGNITO_CLIENT_ID: "REPLACE_ME"`, `ALLOWED_ORIGINS: "https://REPLACE_ME"` and `TRUSTED_PROXY_HOPS: "1"`; the two EKS overlays also switch to real auth (`SKIP_AUTH: "false"`, `COGNITO_USER_POOL_ID: "REPLACE_ME"`), since SKIP_AUTH there was already refused at startup. The gateway refuses to start while any environment value contains `REPLACE_ME` and names the variables (`src/config/placeholder-env.ts`, checked first in the server constructor). `values-multinode` is a local/colima overlay, so a local multi-node run now needs those three set too.

## 0.2.2 — 2026-11-07

### Fixed
- `frontend` production build failed with `"createRequire" is not exported by "__vite-browser-external"`: realtime-modules' client requires `distributed-core/applications/document`, whose ESM chunk imports `node:module`. `vite.config.ts` now stubs that one import (distributed-core importers only, build only).

## 0.2.1 — 2026-11-07

### Security (fix package 20, headers and CSP)
- Gateway HTTP responses (`src/server.ts`, `dispatchApiRoute`) now carry nosniff, `Referrer-Policy`, `X-Frame-Options: DENY`, `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`, a minimal `Permissions-Policy`, and HSTS over TLS (or `TRUST_PROXY=1` with `x-forwarded-proto: https`). Static HTML from `public/` gets a `'self'` policy instead. `/api/uploads/:id` downloads add `nosniff` and `Content-Security-Policy: sandbox` (they were already `attachment`).
- Frontend production builds inject a CSP meta (`frontend/scripts/csp.ts`); `connect-src` comes from `VITE_WS_URL`, `VITE_PLATFORM_API_URL`, `VITE_SOCIAL_API_URL`, `VITE_VIDEO_ENDPOINT`, `VITE_CELL_RESOLVER_URL`, the Cognito region and the new `VITE_CSP_EXTRA_CONNECT`. The inline `window.global` script moved to `public/global-shim.js`. `frame-ancestors` must be sent as a header by the host (ignored in meta).

## 0.2.0 — 2026-11-07

### Changed
- realtime-modules 0.99.3 → **0.146.0**, vendored as `src/vendor/` and `frontend/vendor/` tarballs (`file:` pins in the root, `src/` and `frontend/` package.json; the Dockerfile copies `src/vendor`). Adoption: the gateway's pipeline service opts in to the `pipeline:all` / `pipeline:approvals` firehoses it already scopes itself (NFR #138/#140); everything else in 0.146.0 that applies to this gateway is either already satisfied (CRDT `authz` hook, call identity from the socket's `userContext`, activity publish and auto-subscribe handled by the gateway's tenant-feed guard) or closed by default (untargeted invites, `dmg` chats and call lobbies — the gateway has no hashed-group roster to give `resolveDmGroupMembers`). Tests that relied on the old open defaults opt in where they are about something else.
- Security review package 17 (earlier commits): per-tenant activity feeds, SKIP_AUTH behind INSECURE_DEV_MODE and a loopback bind, Cognito `aud`/`token_use` pinned, enforcing org gate, frame admission before parse, Origin allowlist on upgrade, subject-bound session restore with the resume token in the first frame, production CDK/Helm defaults.

## [Unreleased] — CDK package split (lane X1, 2026-10-14)

### Added
- `cdk/`: `@connorhoehn/realtime-examples-cdk`, the CDK constructs (`ApplicationTables`, `DocumentWorkspaceServices`, `RedisService`, `MessageQueueTask`) plus `dynamodb-schemas.json`, with `aws-cdk-lib` and `constructs` as peer dependencies and no runtime dependencies. Built output in `cdk/dist` is committed. Consumers install a packed tarball (`npm --prefix cdk pack`).
- `e2e/tsconfig.json`: DOM-lib typecheck config for `e2e/` and `cell-router/test`.

### Changed
- Root `tsconfig.json` excludes `e2e`, `cell-router/test`, `cdk` and the broken `scripts/create-scenario.ts` (imports a missing `./lib/sim-helpers`); 553 errors to 0. `cell-router/src/fleet-cli.ts` argument parsing narrowed.
- CLAUDE.md pins and README realtime-modules wording refreshed.

### Compatibility
- The old `realtime-examples/cdk/document-workspace` export (`dist-cdk/`) still works for one release; it is deprecated.

## [Unreleased] — Pipelines Phase 4-A (commit `d64e21c`, 2026-04-26)

Phase-4-A — distributed-core `PipelineModule` wired into platform-api.

### Added
- `platform-api/src/pipelines/bootstrap.ts` — single-node in-process `Cluster.create()` plus `PipelineModule`, instantiated with the 6-field `ApplicationModuleContext`.
- `platform-api/src/pipelines/createBridge.ts` — wraps `PipelineModule` behind the `PipelineBridge` contract; routes `trigger`, `getRun`, `getHistory`, `listActiveRuns`, `cancelRun`, `resolveApproval`, `getPendingApprovals`, and `getMetrics` to the live module.
- `platform-api/src/pipelines/LLMClient.ts` re-exports the `LLMClient` interface from `distributed-core` (concrete Anthropic + Bedrock clients still live in platform-api).

### Changed
- `platform-api/src/index.ts` calls `bootstrapPipeline()` at startup; `SIGTERM` / `SIGINT` handlers now `await` graceful shutdown of the pipeline module.
- `platform-api/src/pipelines/pipelineTriggers.ts` interface extended with `getPendingApprovals` / `getMetrics` surfaces and the local `PendingApprovalRow` shape.
- Bumped `redis@^4` → `redis@^5` in both root `package.json` and `platform-api/package.json` (lockfiles regenerated).

### Tests
- platform-api jest suite: 132 → 155 tests (+23) covering bootstrap lifecycle and the bridge surfaces.

### Cross-repo coordination
- distributed-core sibling pinned at SHA `7eae4f2` for `getPendingApprovals` and `4833c3a` for the `/frontdoor` exports-map fix.

### Notes — Phase-4-B remaining work
- Real-credential E2E (per-developer; needs an Anthropic key).
- Gateway-process IPC plumbing so events emitted by platform-api's `PipelineModule` reach the gateway's WebSocket layer.

## [Unreleased] — Pipelines Phase 0 + Phase 1

### Added
- **Pipelines feature** (`/pipelines`) — visual workflow builder using React Flow:
  - 8 node types: Trigger, LLM, Transform, Condition, Action, Fork, Join, Approval
  - Full-canvas editor with drag-drop node palette, config panel, execution log
  - Inline execution visualization (node state colors, LLM token streaming, edge flow animation)
  - Pipeline list view with search, filters (status, trigger, tags), sort
  - Run replay page with scrubber UI (Phase 5 will wire to WAL)
  - Run history page `/pipelines/:id/runs`
  - Pending approvals page `/pipelines/approvals`
  - Pipeline templates gallery (document summary, meeting notes, content moderation, auto-tag, approval chain, webhook translate)
  - Pipeline icon picker + tag editor in the editor top bar
  - Validation suite (7 error codes, 4 warning codes) with jump-to-node from issues
  - Publish / draft lifecycle with version tracking
  - Copy/paste/duplicate/undo/redo keyboard shortcuts on the canvas
- **Observability feature** (`/observability`) — system-level dashboard:
  - Dashboard, Nodes, Events, Metrics sub-routes
  - KPI cards, node grid with sparklines, event timeline with filter rail, metric charts (recharts)
  - Chaos panel wired to an in-memory chaos state that affects MockExecutor latency + failure rates
- **Executor:** `MockExecutor` Phase 1 in-browser — full §8 + §17 executor contract, streams LLM tokens, handles approval blocking, cancel, fork-branch partial failures, Join modes (all / any / n_of_m) with race-safe sibling cancellation
- **Shared primitives:** `Modal`, `EmptyState`, `Toast` + `ToastProvider`, `ShortcutsHelp`, `IconPicker`, `TagEditor`, `UserPicker`, `CodeEditor`, `Sparkline`, `Chart` (recharts wrapper), `SkeletonCard`, `EventRow` + `eventGlyphs`
- **Gateway service scaffolds:** `pipeline-service.js` + `pipeline-bridge.js` for Phase 4 EventBus-over-WebSocket wiring
- **Backend endpoint:** `GET /api/profiles?q=…` for UserPicker search
- **Reduced-motion support** via `usePrefersReducedMotion` across all animated elements
- **Keyboard shortcut help overlay** triggered by `?`

### Changed
- `AppLayout`: added `Pipelines` and `Observability` primary tabs + Pipelines sub-nav (All / Pending approvals badge) + Observability sub-nav (Dashboard / Nodes / Events / Metrics)
- `CollapsibleSidebar`: added Pipelines section listing the user's pipelines
- `DocumentTypesPage` + `NewDocumentModal`: refactored to consume shared `Modal` + `EmptyState` primitives (visual output unchanged)
- `BigBrotherPanel`: extracted row-rendering to shared `EventRow` + `eventGlyphs` (used by Observability Events too)

### Removed (Phase 0)
- Entire legacy approval/workflow system: `WorkflowPanel`, `useWorkflows`, `WorkflowEngine`, `ApprovalWorkflowRepository`, `approvalWorkflows` route, MCP tools (`document_get_workflow`, `document_advance_workflow`, `my_pending_workflows`), `DocumentType.workflows` field, DocumentTypeWizard Step 4, `approval-workflows` DynamoDB table
- See `PIPELINES_PLAN.md` §12 for the complete file-by-file deletion manifest

### Tests
- 193 new pipeline tests passing (validation, storage, contract, integration, perf, contexts, node components, routes smoke, handleCompatibility)
- 9 tests explicitly skipped with TODOs pointing at Phase 2/3/5 work

### Deferred to later phases
- **Phase 3:** `PipelineModule` in `distributed-core` — sandbox-blocked from this session; will be built from that repo
- **Phase 4:** Real WebSocket bridge from `EventBus` in distributed-core → gateway `pipeline-service` → frontend
- **Phase 5:** WAL replay for historical runs, chaos panel wired to real `ChaosInjector`
