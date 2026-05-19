# @connorhoehn/realtime-modules

Realtime feature toolkit — UI hooks, backend services, and `FeatureManifest`
declarations packaged as feature triples (chat, presence, CRDT, cursors,
reactions, agent-streaming, and more). Consumers wire a transport + storage
adapters; the package provides the fan-out logic and channel contracts.

**Status.** Used by `websocket-gateway` in production. OrgIQ adoption in
progress. Pre-1.0 (`0.x`) — subpath shapes and storage contracts are
unstable; pin exact tags.

## Install

In-tree (gateway and other workspaces in this repo):

```json
{ "dependencies": { "@connorhoehn/realtime-modules": "file:./realtime-modules" } }
```

External consumers (OrgIQ etc.) — pin to a git tag with a subpath workaround,
since the package lives inside `websocket-gateway`:

```json
{
  "dependencies": {
    "@connorhoehn/realtime-modules":
      "github:connorhoehn/websocket-gateway#realtime-modules-v0.1.0"
  }
}
```

npm clones the repo root, so a `prepare` hook in the consumer must `cd
realtime-modules/` before `npm run build`:

```json
{ "scripts": { "prepare": "cd node_modules/@connorhoehn/realtime-modules && npm install && npm run build" } }
```

Peer-deps (`react`, `express`, `ws`, `yjs`, `y-protocols`, `@tiptap/*`) are
all **optional** — install only what the subpaths you import require.

## Subpaths

Server primitives:

- `/server` — CRDT orchestrator (`CRDTService`, `SnapshotManager`,
  `DocumentMetadataService`, `DocumentPresenceService`, store contracts +
  memory impls).
- `/server-ws` — `createWsHandler` factory pairing with the `/client`
  `useWebSocket` hook; lazy-loads `ws`.

Client primitives:

- `/client` — `useWebSocket`, `useCRDT`, `useYjsDoc`, `useAwarenessState`,
  `useIdleDetector`, `GatewayProvider`, `SharedTextEditor` (editor-agnostic).
- `/adapters/tiptap` — Tiptap-specific `TiptapEditor` + toolbar; isolated
  so non-Tiptap consumers don't pull ProseMirror.

Fan-out services (WS subscription + frame routing; pure in-memory unless
you wire a store):

- `/chat` — `ChatService` + `ChatStore` contract + `InMemoryChatStore`.
- `/presence` — in-process `PresenceService` with status tracking.
- `/reactions` — emoji fan-out with per-channel LRU history.
- `/cursor` — cursor-position broadcast with TTL sweep.
- `/social` — social-event WS subscription surface.
- `/call` — hangout/call invite signaling (no WebRTC media plane).
- `/activity` — activity-feed fan-out + `ActivityHistoryStore` contract.
- `/ingest` — WS-side ingest subscription fan-out.
- `/pipeline` — pipeline event subscription + `BusEvent` → frame projection.
- `/typed-documents` — subscribe/unsubscribe surface for typed-document
  events (persistence stays in gateway / platform-api).

Agent:

- `/agent-streaming` — server-side AG-UI v0.1.x emitter: `createAgentStream`,
  `agentStreamMiddleware`, full AG-UI event type tree.

Root entry (`@connorhoehn/realtime-modules`) re-exports the `FeatureManifest`
type plus `/agent-streaming`, `/client`, `/server`, and all fan-out services
for convenience; subpath imports are preferred for tree-shaking.

## Quick start

Backend chat with an in-memory store:

```ts
import { ChatService, InMemoryChatStore } from '@connorhoehn/realtime-modules/chat';

const chat = new ChatService({
  store: new InMemoryChatStore(),
  router: myMessageRouter,
});
```

Client WebSocket hook:

```ts
import { useWebSocket } from '@connorhoehn/realtime-modules/client';

const { state, send, lastMessage } = useWebSocket({
  url: 'wss://gateway.example/ws',
  token: () => getAuthToken(),
});
```

Server-side AG-UI SSE stream:

```ts
import { createAgentStream } from '@connorhoehn/realtime-modules/agent-streaming';

app.post('/agent/run', (req, res) => {
  const stream = createAgentStream({ res });
  stream.runStarted({ runId: 'r1', threadId: 't1' });
  stream.textMessageChunk({ messageId: 'm1', delta: 'hi' });
  stream.runFinished({ runId: 'r1' });
});
```

## Pluggable storage

Each persistent service takes a store via DI. Contracts live alongside
the service; in-memory defaults ship for tests/dev:

- `ChatStore` — `InMemoryChatStore` default.
- `SnapshotStore`, `MetadataStore`, `HotCache` — `MemorySnapshotStore`,
  `MemoryMetadataStore`, `MemoryHotCache` defaults.
- `ActivityHistoryStore` — `InMemoryActivityHistoryStore` default.

Production consumers (e.g. gateway) wire Redis / DynamoDB / S3 adapters
that satisfy these interfaces. The store contracts are load-bearing —
changes are breaking.

## FeatureManifest

Every feature exports a `*Manifest` declaring the env vars it reads, the
WS channel patterns it subscribes/publishes on, the event-catalog
declarations it emits, and any feature dependencies. Host applications
read manifests at boot to build the platform's channel/event contract
without per-feature glue. See `src/feature-manifest/types.ts`.

## Versioning + stability

`0.x` is unstable. Pin to exact git tags (`#realtime-modules-v0.1.0`).
Breaking changes can land in any minor release; storage contracts and WS
frame shapes count as load-bearing surface. `1.0` will mean stable
storage contracts and stable WS protocol.

## Links

- [docs/ADOPTION-GUIDE.md](./docs/ADOPTION-GUIDE.md) — full adoption walkthrough.
- [docs/USAGE-PATTERNS.md](./docs/USAGE-PATTERNS.md) — common wiring patterns.
- [docs/USEWEBSOCKET-GAP-vs-GATEWAY.md](./docs/USEWEBSOCKET-GAP-vs-GATEWAY.md) — `useWebSocket` vs gateway protocol gaps.
- [CHANGELOG.md](./CHANGELOG.md).
- [LICENSE](./LICENSE) — MIT.
