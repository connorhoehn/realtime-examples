# Access-control inventory (Loop 29c, 2026-09-24)

Every HTTP route in platform-api and every gateway WebSocket action / HTTP route
that takes a document, run, pipeline, deck, comment, folder, work-item,
recording or channel id — in the path, the query or the body. Built after five
holes were found one at a time (NFR #135 revision reads, #142 run channels,
#149 document-events, #154 comment routes, #171 suggestion review / agent-edit)
and `transform-run` turned up as a sixth.

**Totals.** platform-api: 267 route registrations walked from the live
`createApp()` router, 170 of them with an id param, plus the body-id routes;
gateway: ~60 WebSocket actions and HTTP routes. About 130 were missing a
resource check or had an insufficient one (a read check on a write, a body id
never compared with the run or document it acts on, an owner taken from the
payload). About 120 are fixed (#175, #176, #180, #181, #182; the guard is #183); the rest are the
OPEN notes below, each with its reason. Commit messages from this sweep say
#172–#174 for what the NFR doc records as #180–#182 — those numbers (and
#177–#179) were taken by other loops the same hour.

**How to read it.** *Check* is what the route does before it touches the
resource. *Verdict*: **OK** (the check fits), **FIXED #n** (was missing or
insufficient; the NFR row has the SHA), **PUBLIC** (open to any signed-in
person on purpose — the reason is given), **INTERNAL** (service-to-service,
shared secret), **OPERATOR** (admin token), **OPEN #n** (still missing or
insufficient; deferred with a reason).

**Conventions** (#135/#154/#171): no bearer → 401; no access, or no such thing →
404; can read but the call writes → 403 `{code:'forbidden'}`.

**Policies used** (no new ACL model):
- `document:read` / `document:edit` — `documentReadGate` (`assertCanRead` / `assertCanEdit`),
  the #135 and #41 rules (owner, editor, viewer, a member of the document's channel,
  a DM the owner filed it in). Wrapped as route middleware in
  `platform-api/src/middleware/resource-access.ts` (`requireDocumentRead`,
  `requireDocumentEdit`, `requireDocumentAccessFor`, `requireChannelMember`) and
  `routes/documentSubrouteGates.ts`. A scoped grant now reads only its own
  document (`assertCanRead` refused a grant for A reading B through a body id).
- run access — `platform-api/src/pipeline/runAccess.ts` (`requireRunAccess('read'|'owner')`),
  the #142 rule: the run's owner (`triggeredBy.userId`), or for reads a reader of
  the run's own document.
- chat membership — `isChannelMember` (#151); call lobbies — `lib/lobbyAccess.ts`
  (#175, reusing `recording:listByLobby`'s DM / room rules and `document:read`).
- gateway — `enforceChannelPermission` / `checkChannelPermission`,
  `DocumentPresenceAccess` (cached 60 s), `RunChannelAuthorizer` (cached),
  `authorizeDocumentOperation`.

**The guard.** `platform-api/src/__tests__/route-access-guard.test.ts` walks the
real Express app (`createApp`) and fails for any route with a `:param` that
neither passes a middleware marked with `accessPolicy` (or `requireAdmin` /
`requireRoomMembership`) nor appears in `route-access-allowlist.ts` with the
reason its check lives elsewhere. A stale allowlist entry fails it too. Body
ids are invisible to a router walk; they are covered here and by the fixed
routes' tests.


## platform-api — documents, decks, comments, work items (NFR #180)

| Route | Method | Ids | Check | Verdict | Frontend caller sends auth |
|---|---|---|---|---|---|
| `/api/documents/:documentId/transform-run` | POST | path documentId (target); body sourceDocumentId | was login only, source read unchecked → `document:edit` target + `document:read` source (a grant for the target cannot read the source) | FIXED #180 | yes |
| `/api/documents/:documentId/summarize-run` | POST | path documentId; body chatChannel | was login only → `document:edit` + member of `chatChannel` (the run reads its history) | FIXED #180 | — (no client caller) |
| `/api/documents/:documentId/diagram-run` | POST | path documentId; body chatChannel | was login only → `document:edit` | FIXED #180 (card channel: see OPEN note) | — (no client caller) |
| `/api/documents/:documentId/agent-edit` | POST | path documentId; body commentId, chatChannel | `assertCanEdit` (#171); comment must belong to the document | OK | yes |
| `/api/documents/:documentId/automations` | GET | path documentId | lists the caller's own definitions only | OK | yes |
| `/api/documents/:documentId/automations` | POST | path documentId | was none (a cron bot writing any document) → `document:edit` | FIXED #180 | yes |
| `/api/documents/:documentId/automations/:automationId` | DELETE | path documentId, automationId | caller-scoped definition + `a.documentId === path` | OK | yes |
| `/api/documents/:documentId/automations/:automationId/run` | POST | path documentId, automationId | caller-scoped only → + `document:edit` | FIXED #180 | yes |
| `/api/documents/:documentId/comments` | GET, POST | path documentId; body parentCommentId, sectionId; query cursor | `assertCanRead` (#154); parent/cursor bound to the document | OK | yes |
| `/api/documents/:documentId/comments/:commentId` | PATCH, DELETE | path documentId, commentId | `assertCanRead` + author / author-or-owner | OK | yes |
| `/api/documents/:documentId/export` | GET | path documentId | was existence only → `document:read` | FIXED #180 | — (no client caller) |
| `/api/documents/:documentId/import` | POST | path documentId | was existence only → `document:edit` | FIXED #180 | — (no client caller) |
| `/api/documents/:documentId/lifecycle`, `/lifecycle/write-policy` | GET | path documentId | was none (full history, reviewers) → `document:read` | FIXED #180 | yes |
| `/api/documents/:documentId/lifecycle/transitions` | POST | path documentId | lifecycle roles only → + `document:read` (roles still decide) | FIXED #180 | yes |
| `/api/documents/:documentId/lifecycle/ownership` | POST | path documentId | was none (anyone claimed lifecycle ownership, which the gates then honour) → `document:edit` | FIXED #180 | — (no client caller) |
| `/api/documents/lifecycle-schema` | GET | — | static table | PUBLIC (no data) | — (no client caller) |
| `/api/documents/:documentId/review-requests` | GET, POST, PATCH `/:requestKey` | path documentId, requestKey; body reviewerId, sectionId | GET was none; POST/PATCH role checks → all + `document:read` | FIXED #180 | yes |
| `/api/documents/:documentId/sections/:sectionId/review-requests` | GET, POST | path documentId, sectionId; body reviewerId | GET was none → `document:read` (POST keeps its owner role) | FIXED #180 | — (no client caller) |
| `/api/documents/:documentId/sections/:sectionId/reviews` | GET, POST | path documentId, sectionId | none → `document:read` (reviewer = reader) | FIXED #180 | yes |
| `/api/documents/:documentId/reviews` | GET | path documentId | none → `document:read` | FIXED #180 | yes |
| `/api/documents/:documentId/sections/:sectionId/items` | GET, POST, PATCH/DELETE `/:itemId`, POST `/:itemId/ack` | path documentId, sectionId, itemId; body assigneeId | none (anyone could reassign a callout to themselves, then answer) → GET/ack/answer `document:read`, create/edit/delete `document:edit` | FIXED #180 | yes |
| `/api/documents/:documentId/sections/:sectionId/items/:itemId/answer` | POST | path ids | addressee check → + `document:read` | FIXED #180 | yes |
| `/api/documents/:documentId/work-items` (+ `/verdicts`, `/:itemId/verdict`) | GET, POST | path documentId, itemId; body context.documentId, assigneeId | none → capture, verdicts `document:read`; `:itemId/verdict` GET also skipped `visibleTo` (reads are now reader-only) | FIXED #180 | yes |
| `/api/documents/:documentId/work-items/:itemId/{propose,applied,reject,reattach,confirm}` | POST | path documentId, itemId; body toSectionId | none → `document:edit` | FIXED #180 | yes |
| `/api/documents/:documentId/work` | GET, PATCH | path documentId | GET existence only → `document:read`; PATCH `document:edit` (unchanged) | FIXED #180 | yes |
| `/api/document-work?scope=` | GET | query scope | org filter only → rows filtered to documents the caller can read | FIXED #180 | yes |
| `/api/documents/:documentId/run-drafts` (+ `/:draftId`) | GET | path documentId, draftId | existence only → `document:read` | FIXED #180 | yes |
| `/api/documents/:documentId/run-drafts/:draftId` | PUT | path ids; body sources[].id, pipelineId | `document:edit`; document sources unchecked → each `document` source read-checked | FIXED #180 | yes |
| `/api/documents/:documentId/run-drafts/:draftId/dispatch`, `/cancel` | POST | path ids; stored sources | `document:edit`; dispatch re-checks every document source as the dispatcher | FIXED #180 | yes |
| `/api/documents/:documentId/revisions` (+ `/:revisionId/{spec,file,slides,slides/:slideId}`) | GET, POST | path documentId, revisionId, slideId; body baseRevisionId | `canReadDocument` / `canEditDocument` in the handler (#135) | OK | yes |
| `/api/deck/row-summaries?ids=` | GET | query ids | `canReadDocument` per id, refused ids dropped | OK | yes |
| `/api/deck/preview` | POST | — | pure render | OK (no id) | yes |
| `/api/deck/fixture` | POST | body from.documentId, from.recordingId | none → `document:read` / recording participant | FIXED #180 | yes |
| `/api/deck/revise`, `/api/deck/revise-run` | POST | body documentId, sources[].id, baseRevisionId | `canEditDocument` on the deck; sources unchecked → each source read-checked (document `document:read`; transcript/recording participant) | FIXED #180 | yes |
| `/api/chat/commands/:trigger/run` | POST | path trigger; body documentId, channel, extra.sourceDocumentId, extra.documents[], extra.recordingId | only `/deck` checked its document → `document:edit` on documentId (a row not written yet is the command's new page), sources `document:read`, recording participant, `/summarize` channel member | FIXED #180 | yes |
| `/api/approvals` | POST | body documentId, sectionId | none → `document:read` (a reviewer is a reader) | FIXED #180 | **fixed** ee9d6e22 (`approvalSync.ts` sent none) |
| `/api/approvals?documentId=` / `?status=` | GET | query documentId | none; `?status` listed every document's decisions → `document:read`; `?status` lists only the caller's own | FIXED #180 | — (no client caller) |
| `/api/typed-documents/:documentId` | PATCH | path documentId | none → creator only (403) | FIXED #180 | — (no client caller) |
| `/api/typed-documents/bulk` | POST | body updates[].documentId, documentIds[] | none (bulk update/delete of anyone's rows; a delete also clears the lifecycle creator `/ownership` reads) → creator only (403) | FIXED #180 | — (no client caller) |
| `/api/typed-documents`, `/api/typed-documents/:documentId` | GET | query typeId; path documentId | none | PUBLIC — a type's records are a shared table (no org stamped; see OPEN note) | yes |
| `/api/document-types/:typeId` | PUT, DELETE | path typeId | none → creator only (403) | FIXED #180 | yes |
| `/api/document-types/:typeId` (+ `/versions`, `/versions/:version`, `/schema`) | GET | path typeId | none | PUBLIC — shared schemas, no content | yes |
| `/api/pipelines/:pipelineId/runs/:runId/review` | POST | path ids; body documentId, suggestionKey | `assertCanEdit(body.documentId)` (#171); a comment-linked run must match its document | OK — see OPEN note for unlinked runs | yes |
| `/api/voice-capture/pcm` | POST | header x-capture-id | `bindOwner(captureId, caller)` | OK | yes |
| `/api/items/mine`, `/api/reviews/mine` | GET | — | caller-scoped | OK (no id) | yes |

**OPEN (documents).**
- The card-target `chatChannel` on `agent-edit` / `diagram-run` is not
  membership-checked: document calls post into `chat:call:<lobby>` threads whose
  members are the call's participants, not `chat-members` rows, so the #151
  lookup would refuse legitimate callers. It posts only a run card linking the
  document the caller can already edit.
- `POST …/runs/:runId/review` for a run with no comment link: the stored run
  row carries no document id, so the review cannot be bound to the run's own
  document; `document:edit` on the named document is still enforced.
- Typed-document records and document types carry no organization; reads are
  shared across tenants.

## platform-api — rooms, social, calls, video, recordings, media (NFR #175)

| Route | Method | Ids | Check | Verdict | Frontend caller sends auth |
|---|---|---|---|---|---|
| `/api/video/sessions` | POST | body lobbyName | none (any DM / private-room lobby) → lobby access (`lib/lobbyAccess.ts`) | FIXED #175 | yes |
| `/api/video/sessions/:sessionId/join` | POST | path sessionId; body lobbyName, role | none (media token for any lobby) → lobby access | FIXED #175 | yes |
| `/api/video/sessions/:sessionId/end` | POST | path sessionId; body lobbyName, participantId, userId | none (evict anyone, end any session) → lobby access + participantId must be the caller's (or the session's starter) | FIXED #175 | **fixed** ee9d6e22 (tab-close beacon → keepalive fetch); ui-components `useVideoCall` copy still beacons, unused here |
| `/api/video/sessions/:sessionId/refresh-token` | POST | path sessionId; body lobbyName, participantId, role | none → lobby access + own participantId | FIXED #175 | yes |
| `/api/video/sessions/document/:documentId`, `/by-lobby/:lobbyName`, `/:sessionId`, `/:sessionId/recording` | GET | path ids; query lobbyName | none (participants, channelArn) → lobby access | FIXED #175 | yes |
| `/api/video/sessions/live` | GET | — | every live lobby in every org → filtered per caller | FIXED #175 | yes |
| `/api/video/reactions?lobbyName=` | GET | query lobbyName | tenant only → lobby access | FIXED #175 | yes |
| `/api/video/captions` | POST | body channelArn | none (captions on any channel) → session's lobby access | FIXED #175 | yes |
| `/api/rooms/:slug/leave` | POST | path slug; body sessionId, participantId | room access; participantId not tied → inherits `/end`'s own-participant check | FIXED #175 | yes |
| `/api/rooms`, `/api/rooms/:slug` (+ members, join, archive, PATCH) | GET/POST/PATCH/DELETE | path slug, userId; body userId | `assertCanAccess` (org + visibility / owner / member), owner for writes | OK / PUBLIC (org-visible rooms are the org's) | yes |
| `/api/rooms/dm` | POST | body targetUserId | mutual follow | OK | yes |
| `/api/rooms/:roomId/join` (legacy) | POST | path roomId | none (then passes `requireRoomMembership`) → DM rooms 404, group rooms need active group membership | FIXED #175 | yes |
| `/api/rooms/:roomId/leave`, `/members` | DELETE, GET | path roomId | self / member | OK | yes |
| `/api/rooms/:roomId/posts` (+ comments, likes, reactions) | all | path roomId, postId, commentId | `requireRoomMembership`; author for edit/delete | OK | yes |
| `/api/rooms/:roomId/posts/:postId/comments/:commentId/likes` | POST | path roomId, postId, commentId | member of A could like a comment in B → post must belong to the room | FIXED #175 | yes |
| `/api/posts?userId=` | GET | query userId | none (another user's posts from every room) → only rooms the caller is in | FIXED #175 | — (no client caller) |
| `/api/profiles/batch?ids=` | GET | query ids | none (private rows in full) → a stranger's private profile shrinks to `{userId, visibility, callForwarding}` | FIXED #175 | yes |
| `/api/profiles/:userId` | GET | path userId | private shown to owner only | PUBLIC (public profiles) | yes |
| `/api/social/follow/:userId` | POST, DELETE | path userId | caller is the follower | PUBLIC / OK | yes |
| `/api/teams/:teamId` (+ channels, members, me) | GET/POST/PATCH/DELETE | path teamId, userId; body userId | org + private-team membership; owner / member for writes | OK | yes |
| `/api/groups/:groupId` (+ invite, invitations, join, leave, members, rooms, visibility) | all | path groupId, action; body userId | owner / admin / member / own invite; public groups open | OK / PUBLIC (public groups) | yes |
| `/api/calls/log/events` | POST | body callerId, targetUserIds, lobbyName, callId | only `joined` pinned the caller (forged history rows) → reporter must be the caller or a target, and named in a `dm:` lobby (403) | FIXED #175 | yes |
| `/api/calls/voicemail` | POST | query toUserId, callId, lobbyName | sender from the token | PUBLIC (anyone may leave anyone a voicemail) | yes |
| `/api/calls/voicemail/:id/audio`, `/:id/listened` | GET, POST | path id | recipient-keyed | OK | yes |
| `/api/recordings/:recordingId/transcribe` | POST | path recordingId | none → participant (`requireOwnRecording`) | FIXED #175 | — (no client caller) |
| `/api/recordings/:recordingId` (+ expiry, playback-token, share, transcript, summary, DELETE) | all | path recordingId | `requireOwnRecording` (`recording:read`); DELETE also `startedBy` | OK | yes |
| `/api/recordings?lobbyName=` | GET | query lobbyName | own, or `recording:listByLobby` | OK | yes |
| `/api/recordings/share/:shareToken/playback` | GET | path shareToken | the unexpired token is the grant | PUBLIC (link holders) | public (share-link page, by design) |
| `/api/media/catalog/batches` | POST | body batchId | none | OPEN — one global host catalog with no owner field; the walker and the page both call it with ordinary user tokens. Needs an ownership model, not a gate. | — (no client caller) |
| `/api/media/catalog`, `/catalog/bursts/:burstId`, `/catalog/files/:fileId` | GET | path ids | none | OPEN — same | yes |
| `/api/work-graph/*` (people/:personId/graph, nodes/:id, edges/:id, sharing-grants/:id, transcripts/:id/ask, previews/:handle, collaboration-requests/:id, actions, references/resolve) | all | path/body ids | `resolveViewer` (verified sub + org → memberships), `authorizeDay` / grant / capability per read | OK | yes |
| `/api/work-graph/compute-sessions/:personId/:requestKey/:sessionId` (+ `/use`) | GET, POST, DELETE | path ids | `session.viewerId === caller`, revalidated | OK | yes |
| `/api/activity`, `/api/social/*` lists, `/api/calls/log*`, `/api/items/mine` | GET | — | caller-scoped | OK (no id) | yes |

## platform-api — pipelines and runs (NFR #181) and operator surfaces / images (NFR #182)

Run rule (`pipeline/runAccess.ts`): owner = `triggeredBy.userId` (live snapshot or stored row); `run:read` also admits a reader of the run's own document; a stored row under another `:pipelineId` is 404; a document reader on an owner action is 403.

| Route | Method | Ids | Check | Verdict | Frontend caller sends auth |
|---|---|---|---|---|---|
| `/api/pipelines/:pipelineId/runs` | POST | path pipelineId; body definition, triggerPayload, runId | caller's own (or inline) definition, `pinRequester` (#47), `serviceOnBehalfOf` for gateway-signed calls | OK | **fixed** ee9d6e22 (`PipelineDemoPage` trigger); others yes |
| `/api/pipelines/:pipelineId/runs` | GET | path pipelineId | bridge path was global → rows filtered to runs the caller may read | FIXED #181 | yes |
| `/api/pipelines/:pipelineId/runs/:runId`, `/history` | GET | path ids | none (`getRun(runId)` ignored pipelineId) → `run:read` | FIXED #181 | yes |
| `/api/pipelines/:pipelineId/runs/:runId/audit` | GET | path ids | none → `run:read` | FIXED #181 | — (no client caller) |
| `/api/pipelines/audit/search` | GET | query actor, pipelineId | none → `actor` pinned to the caller unless the pipeline is the caller's | FIXED #181 | — (no client caller) |
| `/api/pipeline/runs/:runId/image-lineage` | GET | path runId; query pipelineId | none → `run:read` | FIXED #181 | yes |
| `/api/v2/pipelines/:pipelineId/runs/:runId` | GET | path ids | none → `run:read` (mount gate) | FIXED #181 | yes |
| `/api/v2/pipelines/:pipelineId/runs` | POST | path pipelineId; body triggerPayload | caller's definition; requester not pinned → `pinRequester` | FIXED #181 | — (no client caller) |
| `/api/pipelines/:runId/cancel` | POST | path runId | none on bridge / forwarded paths → `run:owner` | FIXED #181 | yes |
| `/api/pipelines/:pipelineId/runs/:runId/force-fail` | POST | path ids | none → `run:owner` | FIXED #181 | yes |
| `/api/pipelines/:pipelineId/runs/:runId/retry/:nodeId` | POST | path ids; body inputs | system-pipeline fallback skipped the owner; payload not pinned → `run:owner` first, `pinRequester` | FIXED #181 | yes |
| `/api/pipelines/:pipelineId/runs/:runId/resume` | POST | path ids; query fromNodeId | system-pipeline fallback, no owner → `run:owner` | FIXED #181 | yes |
| `/api/pipelines/:pipelineId/runs/:runId/replay` | POST | path ids; body triggerPayload | caller's definition + `pinRequester` | OK | — (no client caller) |
| `/api/pipelines/:pipelineId/runs/:runId/breakpoint/:stepId/resolve` | POST | path ids | none → `run:owner` | FIXED #181 | yes |
| `/api/pipelines/:pipelineId/runs/:runId/breakpoint/:stepId/patch` (+ `/:patchId`) | POST, DELETE | path ids | none (rewrote someone's paused context) → `run:owner` | FIXED #181 | **fixed** ee9d6e22 (`api/pipelineBreakpointPatch.ts` sent cookies only) |
| `/api/pipelines/:runId/approvals` | POST | path runId; body stepId, decision | only when user approvers were listed and the gate was found → fails closed: listed approver, else run access; role-only gates are the owner's | FIXED #181 | yes |
| `/api/pipelines/approvals` | GET | query userId | every pending gate, with step outputs → only gates the caller can decide | FIXED #181 | yes |
| `/api/pipelines/runs/active` | GET | — | every user's active runs → caller's | FIXED #181 | — (no client caller) |
| `/api/chat/panels/:kind/:id` | GET | path kind, id (`pipelineId:runId`) | run fallback unchecked → run access or member of the run's channel | FIXED #181 | yes |
| `/api/judgments/:judgmentId/raw-text` | GET | path judgmentId | none → `run:read` on the judgment's run | FIXED #181 | yes |
| `/api/judgments/aggregates` | GET | query pipelineId, rubricId | none → caller's pipeline or a system one | FIXED #181 | yes |
| `/api/pipelines/:pipelineId/cost`, `/estimate` | GET | path pipelineId | global rollup → caller's pipeline or a system one | FIXED #181 | yes |
| `/api/pipelines/defs/:pipelineId` (+ publish), `/api/pipelines/:pipelineId` | GET/PUT/DELETE/POST | path pipelineId; body id | `definitionsRepo.get(caller, id)`, body id must equal path | OK | yes; dev script `scripts/playwright/buildPipeline.mjs` sends none (not the app) |
| `/api/agent-loops/:runId` (+ files, tail, instruct, shell-url, stop, pause, resume) | GET, POST | path runId, fileId | `authorize()`: requester or chat-channel viewer; shell-url requester only | OK | yes |
| `/api/pipelines/dlq` (+ `/peek/:id`) | GET | path id; query filters | none (every user's dead letters) → only runs the caller can see | FIXED #182 | yes |
| `/api/pipelines/dlq/redrive`, `/purge` | POST | body ids | rate limit only → owner of every id | FIXED #182 | yes |
| `/api/pipelines/inspector/pending`, `/inflight`, `/peek/:runId` | GET | path runId | none (full run snapshots) → filtered / `run:read` | FIXED #182 | — (no client caller) |
| `/api/pipelines/inspector/summary`, `/api/pipelines/metrics`, `/health`, `/dashboard-data`, `/api/observability/*` | GET | — | global counts only | OPERATOR-grade data, no per-user content (left open) | yes |
| `/api/capabilities/pipelines` (+ `/:name`) | GET | path name | `listAll()` (every user's definitions) → caller's + system | FIXED #182 | **fixed** ee9d6e22 (`PipelineDemoPage` capabilities) |
| `/api/images/:imageId` (+ `/metadata`) | GET | path imageId | none (the UUID was the only protection) → uploader only | FIXED #182 (see OPEN) | yes |
| `/api/pipeline/preview/adjust-layer`, `/vision` | POST | body imageId | none → uploader only | FIXED #182 | **fixed** — ui-components `755caad2` (`PipelineNodeRuntimeValue.authHeaders`), frontend `cc366898` passes `platformAuthHeaders()` (NFR #194) |
| `/internal/pipeline-access/authorize` | POST | body runId, documentId, userId | HMAC envelope (fails closed without `SERVICE_AUTH_SECRET`); a body documentId overrode the run's own document → the run's own document wins | FIXED #181 | — (internal HMAC) |
| `/internal/work-graph/{authorize,replay,ingest}` | POST | body ids | HMAC envelope, 30 s TTL, fails closed | INTERNAL | — (no client caller) |
| `/internal/metrics`, `/health`, `/api/health` | GET | — | none | PUBLIC (process counters, liveness) | — (no client caller) |
| `/hooks/pipeline/:path` | POST | path | the owner's binding; HMAC + replay window when the binding has a secret | PUBLIC by design (an unsigned binding is the owner's choice) | — (no client caller) |
| `/hooks/lvs/recording` | POST | body recording ids | `LVS_WEBHOOK_SECRET` HMAC, fails closed unless SKIP_AUTH | INTERNAL | — (no client caller) |
| `/api/admin/*` (incl. `/rooms/:slug`) | GET | path slug | `requireAdmin` (`ADMIN_TOKEN`; 503 when unset unless SKIP_AUTH) | OPERATOR (compare is not constant-time — noted) | — (no client caller) |

**OPEN (pipelines).** DLQ and the inspector were scoped per caller rather than
put behind `requireAdmin`: the DLQ page is a normal user page and dev sets the
admin token. Images a pipeline step produced carry no uploader, so their random
id is still the only protection; media-walker images pass for the same reason.

## Gateway — WebSocket actions and HTTP routes (NFR #176)

Auth for every WS row is the verified socket identity (JWT subprotocol; SKIP_AUTH in dev). `ECP` = `enforceChannelPermission` → `checkChannelPermission` (JWT `channels` claim, `public:`, admin, org gate, pipeline / doc-presence denials). `DPA` = `DocumentPresenceAccess` (cached 60 s, via platform `/internal/pipeline-access/authorize`). `RCA` = `RunChannelAuthorizer` (cached). `ADO` = `authorizeDocumentOperation`.

| Action / route | Ids | Check | Verdict | Frontend caller sends auth |
|---|---|---|---|---|
| `social.subscribe` | payload channelId | none — straight onto the router (DMs, `doc-comments:`, `doc-work:`, `pipeline:run:`, other orgs) → the `subscribe` gate (`gateRawChannelSubscribe`: doc-work refused, DPA for `doc:`/`doc-comments:`, then ECP) | FIXED #176 (c981c06f) | n/a (socket identity) |
| `activity.subscribe`, `activity.getHistory` | payload channelId | none → same gate; history serves only `activity:broadcast` | FIXED #176 (c981c06f) | n/a (socket identity) |
| `activity.publish` | — | global feed | PUBLIC (crosses tenants — noted) | n/a (socket identity) |
| `pipeline.getRun`, `pipeline.getHistory` | payload runId | none (service-signed call, no user) → `RunChannelAuthorizer.mayActOnRun` read (owner or document reader) | FIXED #176 (166e1426) | n/a (socket identity) |
| `pipeline.cancel`, `resumeFromStep`, `resolveBreakpoint` | payload runId, stepId | none → owner only | FIXED #176 (166e1426) | n/a (socket identity) |
| `pipeline.resolveApproval` | payload runId, stepId, decidedBy | global allowlist; payload `decidedBy` stood in for the socket → owner, named approver or document reader; the socket is the decider | FIXED #176 (166e1426) | n/a (socket identity) |
| `pipeline.subscribe` | payload channel | RCA; firehose / approvals scoped | OK | n/a (socket identity) |
| `pipeline.trigger` | payload pipelineId | delegated to platform with `onBehalfOf` | OK | n/a (socket identity) |
| `pipeline.test-emit` / `sim-emit` | — | `DCORE_ENABLE_TEST_EMIT=1` | INTERNAL (env, fails closed) | n/a (socket identity) |
| `chat.history`, `chat.members`, `chat.receipts` | payload channel | membership / DM gate only, no ECP (open, cross-org channels) → ECP first | FIXED #176 (b7a6d49e) | n/a (socket identity) |
| `chat.addMembers` | payload channel, userIds | membership only; the first caller on an open channel became owner → ECP first | FIXED #176 (b7a6d49e) | n/a (socket identity) |
| `chat.join`, `send`, `edit`, `delete`, `read`, `removeMember`, `typing` | payload channel, messageId | ECP + DM + membership (+ own message / owner) | OK | n/a (socket identity) |
| `cursor.update`, `cursor.get` | payload channel | none → ECP | FIXED #176 (b7a6d49e) | n/a (socket identity) |
| `cursor.subscribe`, `reaction.subscribe` | payload channel | ECP | OK | n/a (socket identity) |
| `reaction.send` | payload channel, targetId | none (durable write + fan-out) → ECP | FIXED #176 (b7a6d49e) | n/a (socket identity) |
| `reaction.remove` | payload channel | caller's own | OK | n/a (socket identity) |
| `crdt.restoreSnapshot`, `clearDocument`, `saveVersion`, `seedDocument` | payload documentId + channel | ADO on documentId but acted on `channel` → refused unless `channel === 'doc:'+documentId` | FIXED #176 (b7a6d49e) | n/a (socket identity) |
| `crdt.subscribe`, `update`, `getSnapshot`, `awareness`, `listSnapshots`, `getSnapshotAtVersion`, `deleteDocument`, `updateDocumentMeta`, `deduplicateSections`, `listDocuments`, `getDocumentPresence`, `createDocument` | payload documentId / channel | ADO (read / edit / manage / create), filtered lists | OK | n/a (socket identity) |
| `presence.set` | payload channels[] | DPA only for `doc:` / work-node channels → ECP drops any refused channel | FIXED #176 (8f5eadd8) | n/a (socket identity) |
| `presence.subscribe`, `presence.get`, `presence.heartbeat` | payload channel | ECP + DPA / work-node access | OK | n/a (socket identity) |
| `document-events.subscribe` | payload documentId | DPA (#149) | OK (fails open when platform is not wired — dev only) | n/a (socket identity) |
| `doc-work.subscribe` | payload documentId / scopeId | ADO or grant read; type scope org-qualified | OK | n/a (socket identity) |
| `document-folders.*` (list, read, rename, move, delete, moveDocuments) | payload folderId, documentIds | org from the verified actor; ADO per document; `requireVisibleFolder` | OK | n/a (socket identity) |
| `fileupload.request-upload`, `complete`, `cancel` | payload channel, id | ADO(update) for `doc:`, else ECP; uploader for complete/cancel | OK | n/a (socket identity) |
| `notification.*` | notification ids | own userId | OK | n/a (socket identity) |
| `room.join`, `room.leave` | payload slug, userId | payload `userId` trusted (join as / evict anyone) → socket identity (SKIP_AUTH keeps the `?as=` hint) | FIXED #176 (8f5eadd8) | n/a (socket identity) |
| `room.subscribe`, `room.announce`, `room.subscribe-index` | payload slug | none | OPEN — ECP would refuse any non-admin whose token does not list the room, breaking real joins; needs a room-membership rule in the gateway | n/a (socket identity) |
| `call.invite` | payload callId, lobbyName, callerId | callerId must be the socket; `canCall` via `CALL_POLICY_URL` | OK (allows all when `CALL_POLICY_URL` is unset — noted) | n/a (socket identity) |
| `call.accepted`, `participant-state`, `ended`, `cancelled`, `declined` | payload callId, lobbyName | callerId match only, no participant check | OPEN — needs call-state lookups, not a wrapper | n/a (socket identity) |
| `chat:dmg:*` group DMs (history, members, receipts) | channel | pass ECP as `chat.join` does | OPEN — needs a conversation-membership lookup the gateway does not have | n/a (socket identity) |
| HTTP `GET /api/chat/channel/:channel/history` | url channel | `chat:dm:` names only → + `checkChannelPermission` | FIXED #176 (8f5eadd8) | yes |
| HTTP `GET/POST/DELETE /api/chat/pins` | query/body channel, messageId | `chat:dm:` names only → + `checkChannelPermission` | FIXED #176 (8f5eadd8) | yes |
| HTTP `GET /api/presence/channel/:channel` | url channel | DPA for `doc:` / work node only → + `checkChannelPermission` | FIXED #176 (8f5eadd8) | yes |
| HTTP `POST /hooks/pipeline/:path` | url path | HMAC only when `PIPELINE_WEBHOOK_SECRET` set (unsigned triggers otherwise) → 503 when unset unless `SERVICE_AUTH_DEV_OPEN` / `SKIP_AUTH` | FIXED #176 (8f5eadd8) | — (no client caller) |
| HTTP `PUT/GET /api/uploads/:id` | url uploadId | tenant + grant, uploader or live subscription (forgeable through social/activity — closed by c981c06f) | OK after #176 | yes |
| HTTP `GET /api/calls/active`, `/api/chat/conversations`, `PATCH /api/chat/conversations/:channel` | url channel | caller's own rows | OK | yes |
| HTTP `/api/channels/:ch/messages`, `/api/presence/:ch`, `/api/chat/:ch/history`, `/api/activity/:ch/history`, `/api/activity/dlq`, `/api/feature-flags*`, notify, `/internal/postmortem` | url channel | `guardServiceAuthRawHttp` HMAC, 503 unless `SERVICE_AUTH_DEV_OPEN` | INTERNAL (fails closed) | — (no client caller) |
| HTTP `GET /api/capabilities?channel=` | query channel | DM member check | PUBLIC (config only, no content) | yes |
| HTTP `/health`, `/ready`, `/livez`, `/cluster`, `/stats`, `/metrics*`, `/internal/metrics` | — | none | PUBLIC (no resource ids) | — (no client caller) |

## Frontend callers of newly protected platform-api routes

The protected routes answer 401 without a bearer, so every caller must send the
signed-in token. Checked 2026-09-24 after the run page regressed to 401
("Run not available"): the module-level run clients sent none.

Re-checked every row the same night (NFR #186, the last column of each table
above), across `frontend/src`, the pinned realtime-modules client and
ui-components: four more callers sent no bearer and are fixed in `ee9d6e22`
— `renderers/decisions/approvalSync.ts` (`/api/approvals`),
`api/pipelineBreakpointPatch.ts` (cookies only), `pages/PipelineDemoPage.tsx`
(capabilities, trigger) and `useVideoCall`'s tab-close `sendBeacon` to `/end`
(now a keepalive fetch). The last one, ui-components'
`AdjustLayerSliderPanel` (`/api/pipeline/preview/adjust-layer`), sends the
host's bearer since NFR #194 (ui-components `755caad2`, frontend `cc366898`).

| Route group | Caller(s) | Bearer |
|---|---|---|
| run read / history / v2 read / lineage | `frontend/src/api/pipelineRuns.ts` (run page, compare, Activity run pane via `chat/runPanel.ts`) | **fixed** c751d073 (`platformAuthHeaders`) |
| run list | `components/pipelines/context/PipelineRunsContext.tsx` | yes |
| judgments | `frontend/src/api/judgments.ts` | **fixed** c751d073 |
| DLQ list / redrive / purge / run lookup | `frontend/src/api/pipelineDLQ.ts` | **fixed** c751d073 |
| retry / force-fail / resume | `frontend/src/api/pipelineRetry.ts`, `pipelineResume.ts` | **fixed** c751d073 |
| approvals POST / pending list | `components/pipelines/PendingApprovalsPage.tsx`, `hooks/usePendingApprovals.ts` | **fixed** c751d073 |
| trigger | `components/pipelines/hooks/useTriggerRun.ts`, `chat/commands/dispatch.ts` | yes |
| chat panels | `chat/sidePanels.tsx`, `chat/runPanel.ts` | yes |
| deck deck-revise run, fixture, revise, revise-run, revisions | `components/doc-editor/deckApi.ts` | yes |
| transform-run | `hooks/useDocumentTransform.ts` | yes |
| agent-edit | `hooks/useAgentRunStatus.ts` (`requestPipelineRun`) | yes |
| automations | `components/doc-editor/automation/useDocumentAutomations.ts` | yes |
| lifecycle, review requests, reviews, items | `hooks/useDocumentLifecycle.ts`, `useDocumentReviews.ts`, `useDocumentItems.ts` | yes |
| run drafts / work | `components/doc-editor/explorer/RunDraftPane.tsx` | yes |
| approvals log | `renderers/decisions/approvalSync.ts` | **fixed** ee9d6e22 (sent none: the renderer passes no token) |
| typed documents, document types | `hooks/useTypedDocuments.ts`, `lib/documentTypeApiAdapter.ts` | yes |
| video sessions | `hooks/useVideoCall.ts`, `useVideoSessions.ts`, `useLiveLobbies.ts`, `usePlaybackReactions.ts`, `useWatchableStream.ts`, `components/hangout/*` | yes (the tab-close `/end` is a keepalive fetch with the bearer since ee9d6e22) |
| recordings | `hooks/useRecordingCards.ts`, `useRecordingState.ts`, `useTranscript.ts`, `pages/RecordingsPage.tsx` | yes; `pages/SharedRecordingPage.tsx` is the public share link |
| call log, profiles batch | `hooks/useCallLog.ts`, `pages/ContactsPage.tsx` | yes |
| images | `hooks/useAuthedAttachmentSrc.ts`, `MediaCatalogPage` (`useAuthedMediaSrc`) | yes (blob fetch with bearer) |
| capabilities, demo trigger | `pages/PipelineDemoPage.tsx` | **fixed** ee9d6e22 |
