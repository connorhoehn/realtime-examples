# Build a New App in a Day

A getting-started guide for the capability platform. This guide walks through
the end-to-end path for building an app with chat, presence, and collaborative
document editing on top of the platform's shared libraries and services.

> **Maturity disclaimer — read this first.** Feature CRDs (Section 4) are
> designed but not implemented — they are M2/M3 work on the 9-month roadmap.
> `realtime-modules` v0.7.0 ships the four missing hooks (`useChat`,
> `usePresence`, `useReactions`, `useActivity`) as part of M1 foundation
> cleanup. `service-runtime` v0.2.0 adds JWT, CORS, graceful shutdown, and the
> config loader described in Section 5. Until CRDs ship, feature wiring is done
> manually in gateway's `server.ts`. This guide is deliberately forward-looking
> so you build to the stable API surface today and get operator-managed
> infrastructure for free when the CRDs land.

---

## Section 1 — What you're building

You are building a collaborative workspace app: a real-time chat room on the
right sidebar, online-user presence avatars in the channel header, and a
shared text document in the main pane that multiple users can edit
simultaneously. The backend is the realtime-examples (WS edge) plus an
optional thin Express service for any custom REST logic. The frontend composes
directly from `@connorhoehn/realtime-modules` hooks and
`@connorhoehn/ui-components` composites — the same library stack used by OrgIQ
and every other app in the platform.

---

## Section 2 — Setup

### 2.1 npm packages

Install the three client/service libraries:

```bash
npm install \
  @connorhoehn/realtime-modules@^0.7.0 \
  @connorhoehn/ui-components@^2.4.0 \
  @connorhoehn/service-runtime@^0.2.0
```

Peer dependencies you will already have (or need to add):

```bash
npm install react react-dom yjs y-protocols
```

`realtime-modules` ships Yjs as an optional peer — CRDT features require it;
chat/presence/reactions do not.

### 2.2 Environment variables

**Gateway-side** (your running `realtime-examples` instance):

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `8080` | HTTP + WS listen port |
| `REDIS_ENDPOINT` | `redis` | Redis host |
| `REDIS_PORT` | `6379` | Redis port |
| `ENABLED_SERVICES` | `chat,presence,cursor,reaction,crdt` | Comma-separated feature toggles |
| `COGNITO_REGION` | — | AWS Cognito region (required for JWT auth) |
| `COGNITO_USER_POOL_ID` | — | Cognito user pool ID |
| `SKIP_AUTH` | `false` | Set `true` in local dev to bypass JWT checks |
| `ALLOWED_ORIGINS` | `*` | CORS allowlist (comma-separated) |
| `DYNAMODB_CHAT_TABLE` | `chat-messages` | DDB table for chat persistence |
| `DYNAMODB_CRDT_TABLE` | `crdt-snapshots` | DDB table for CRDT snapshots |
| `SERVICE_AUTH_SECRET` | — | HMAC secret for service-to-service auth |
| `SERVICE_AUTH_ALLOWED_SERVICES` | — | Comma-separated allowed caller names |

**Frontend** (Vite / your bundler):

| Variable | Purpose |
|---|---|
| `VITE_GATEWAY_URL` | WebSocket endpoint, e.g. `ws://localhost:8080` |
| `VITE_COGNITO_REGION` | Cognito region for token acquisition |
| `VITE_COGNITO_CLIENT_ID` | Cognito app client ID |

### 2.3 Local dev — docker-compose

The gateway ships a `docker-compose.yml` at the repo root that spins up the
gateway with Redis. Start your backing services:

```bash
# From the realtime-examples repo
docker-compose up -d
```

This starts:
- `realtime-examples` on port 8080 (WS + HTTP)
- `core-redis` on port 6379

If you are already running the shared backing services from
`hoehn-claude-orchestrator/services/docker-compose.yml` (DDB-local + Redis),
Tilt auto-detects them and skips spinning up duplicates. When using shared DDB,
set `DDB_TABLE_PREFIX` so table names don't collide across consumers:

```bash
DDB_TABLE_PREFIX=myapp_ docker-compose up -d
```

For a pure local run without Docker, copy `config/local-dev.env` and start
Redis locally, then:

```bash
cp config/local-dev.env .env
SKIP_AUTH=true npx ts-node src/server.ts
```

---

## Section 3 — Frontend skeleton

Below is a complete, runnable React app file. It uses
`GatewaySocketProvider` to open and manage the WS connection, then composes
the chat, presence, and CRDT hooks inside a `CollaborativeWorkspace` component.

```tsx
// src/App.tsx
import React from 'react';
import {
  GatewaySocketProvider,
  useChat,
  usePresence,
  useCRDT,
} from '@connorhoehn/realtime-modules/client';
import {
  AppShell,
  ChannelHeader,
  ChatPanel,
  PresenceAvatars,
  SharedTextEditor,
} from '@connorhoehn/ui-components';

// ---------------------------------------------------------------------------
// Auth helper — swap in your Cognito / custom token source
// ---------------------------------------------------------------------------
function getAuthToken(): string {
  return localStorage.getItem('access_token') ?? '';
}

// ---------------------------------------------------------------------------
// Root
// ---------------------------------------------------------------------------
export function App() {
  return (
    <GatewaySocketProvider
      url={import.meta.env.VITE_GATEWAY_URL}
      token={getAuthToken()}
      channel="docs:my-room"
      features={['chat', 'presence', 'agent-streaming']}
    >
      <AppShell header={<MyHeader />}>
        <CollaborativeWorkspace channel="docs:my-room" />
      </AppShell>
    </GatewaySocketProvider>
  );
}

// ---------------------------------------------------------------------------
// Header
// ---------------------------------------------------------------------------
function MyHeader() {
  return <div className="px-4 py-2 font-semibold">My Workspace</div>;
}

// ---------------------------------------------------------------------------
// Main workspace — chat + presence + collaborative text
// ---------------------------------------------------------------------------
function CollaborativeWorkspace({ channel }: { channel: string }) {
  const { messages, sendMessage } = useChat(channel);
  const { roster } = usePresence(channel);
  const { doc, awareness } = useCRDT(channel);

  return (
    <div className="flex h-full">
      {/* Document pane */}
      <main className="flex-1 flex flex-col overflow-hidden">
        <ChannelHeader name="My Room" memberCount={roster.length} />
        <SharedTextEditor doc={doc} awareness={awareness} className="flex-1" />
      </main>

      {/* Sidebar */}
      <aside className="w-80 border-l flex flex-col">
        <PresenceAvatars users={roster} className="p-3 border-b" />
        <ChatPanel
          messages={messages}
          onSendMessage={sendMessage}
          className="flex-1 overflow-y-auto"
        />
      </aside>
    </div>
  );
}
```

**Key decisions reflected here:**

- `GatewaySocketProvider` lives at the tree root — one WS connection for the
  whole app. Child hooks read it from context; no prop-drilling.
- The `features` prop tells the provider which channels to auto-subscribe to
  on connect (`'chat'` and `'presence'` are wired at the provider level;
  `'agent-streaming'` is stored in context for child hooks).
- `token` is a standard bearer token passed as the `bearer-token-v1` WS
  subprotocol. In local dev with `SKIP_AUTH=true` on the gateway, any non-empty
  string works.
- `useCRDT` returns a live Yjs `Doc` and `Awareness` object. Pass them directly
  to `SharedTextEditor`, which wraps a Tiptap editor (or swap in a Monaco /
  CodeMirror adapter from `@connorhoehn/realtime-modules/adapters/tiptap`).

### 3.1 Auth wiring

In production the token comes from Cognito. A minimal token-fetch helper using
the AWS Cognito Hosted UI or the Amplify SDK:

```ts
import { fetchAuthSession } from 'aws-amplify/auth';

export async function getAuthToken(): Promise<string> {
  const { tokens } = await fetchAuthSession();
  return tokens?.accessToken?.toString() ?? '';
}
```

In local dev, set `SKIP_AUTH=true` on the gateway and pass any non-empty
string — the auth middleware returns a synthetic user context and skips
Cognito validation.

---

## Section 4 — Backend declarations (CRDs)

> **Status: designed, not yet implemented.** This section describes the
> `platform.connorhoehn.dev/v1alpha1` feature-CRD subsystem planned for M2/M3.
> The design document lives at
> `dc-k8s-operator/docs/feature-crds-design.md`. Until CRDs ship, wire
> features manually in `realtime-examples/src/server.ts` (see Section 4.1
> below).

When the feature-CRD subsystem ships, you declare your app's realtime
capabilities as Kubernetes custom resources. The operator reconciles them into
DDB tables, Redis keyspaces, and event-catalog schema registrations, then
publishes the resulting config to the gateway via a `ControlPlaneChannel` DC
primitive. No manual wiring in `server.ts` required.

```yaml
# k8s/my-app/features.yaml
apiVersion: platform.connorhoehn.dev/v1alpha1
kind: ChatRoom
metadata:
  name: my-room
  namespace: my-app
spec:
  channel: chat:my-room
  persistence:
    backend: ddb
    retentionDays: 90
    # Optional: supply a dedicated DynamoDB table for this channel's messages.
    # When present, the gateway routes writes for chat:my-room to this table
    # instead of the global DYNAMODB_CHAT_TABLE env var.
    # Per-channel table mapping is now LIVE — ChannelAwareChatStore consumes
    # this value on CR reconcile.
    tableName: my-app-chat-messages
  eventBundle: chat@1.0.0
---
apiVersion: platform.connorhoehn.dev/v1alpha1
kind: PresenceGroup
metadata:
  name: my-room
  namespace: my-app
spec:
  channel: chat:my-room
  eventBundle: presence@1.0.0
---
apiVersion: platform.connorhoehn.dev/v1alpha1
kind: CollaborativeDocument
metadata:
  name: my-room-doc
  namespace: my-app
spec:
  channel: docs:my-room
  eventBundle: crdt-document@1.0.0
  snapshotStore:
    backend: ddb
```

CRDs live under the `platform.connorhoehn.dev` API group (separate from the
existing `distributed-core.dev` workload CRDs) so RBAC grants for feature
teams do not touch workload infrastructure.

### 4.1 Manual wiring today (before CRDs)

Until the operator ships, register features directly in
`realtime-examples/src/server.ts`. Look for the `enabledServices` config block
and add your channel names. The chat and presence services are enabled by
default when `ENABLED_SERVICES` includes `chat` and `presence`. CRDT channels
are registered per-document via `CRDTService.registerDocument()`.

---

## Section 5 — Service-side (if you have a backend)

If your app needs custom REST endpoints, agentic pipelines, or webhook
handling, spin up a thin Express service using `service-runtime` v0.2.0. This
package bundles every cross-cutting concern a platform service needs so you
spend zero time on boilerplate.

```ts
// src/index.ts
import http from 'node:http';
import express from 'express';
import {
  createLogger,
  makeHealthHandler,
  createJwtVerifier,
  requireJwt,
  createCorsMiddleware,
  createShutdownManager,
  loadConfig,
} from '@connorhoehn/service-runtime';

// ---------------------------------------------------------------------------
// 1. Load + validate config at startup — fail fast with all errors at once
// ---------------------------------------------------------------------------
const config = loadConfig({
  PORT:             { env: 'PORT',                    type: 'number',  default: 3001 },
  GATEWAY_URL:      { env: 'GATEWAY_URL',             type: 'string',  required: true },
  COGNITO_REGION:   { env: 'COGNITO_REGION',          type: 'string',  required: true },
  COGNITO_POOL_ID:  { env: 'COGNITO_USER_POOL_ID',    type: 'string',  required: true },
  LOG_LEVEL:        { env: 'LOG_LEVEL',               type: 'string',  default: 'info' },
});

// ---------------------------------------------------------------------------
// 2. Logger — pino under the hood, JSON in prod, pretty in dev
// ---------------------------------------------------------------------------
const logger = createLogger({ service: 'my-app', level: config.LOG_LEVEL as string });

// ---------------------------------------------------------------------------
// 3. JWT verifier — validates Cognito tokens (RS256, JWKS auto-fetch)
// ---------------------------------------------------------------------------
const verifyJwt = createJwtVerifier({
  region:     config.COGNITO_REGION as string,
  userPoolId: config.COGNITO_POOL_ID as string,
});

// ---------------------------------------------------------------------------
// 4. Express app
// ---------------------------------------------------------------------------
const app = express();

app.use(express.json());
app.use(createCorsMiddleware({ origins: ['http://localhost:5173'] }));

// Health endpoint — returns { status, checks } with per-check timeouts
app.get('/health', makeHealthHandler({
  checks: [
    { name: 'self', check: async () => ({ ok: true }) },
  ],
}));

// Protected route example
app.get('/api/workspace/:id', requireJwt(verifyJwt), async (req, res) => {
  const { sub, email } = (req as any).jwtPayload;
  logger.info({ workspaceId: req.params.id, sub }, 'workspace fetch');
  res.json({ id: req.params.id, owner: email });
});

// ---------------------------------------------------------------------------
// 5. HTTP server + graceful shutdown
// ---------------------------------------------------------------------------
const server = http.createServer(app);
const shutdown = createShutdownManager({ logger });

shutdown.addHook('http', () => new Promise((resolve) => server.close(resolve)));

server.listen(config.PORT, () => {
  logger.info({ port: config.PORT }, 'my-app listening');
});

process.on('SIGTERM', () => shutdown.shutdown('SIGTERM'));
process.on('SIGINT',  () => shutdown.shutdown('SIGINT'));
```

**What `service-runtime` provides:**

| Export | What it does |
|---|---|
| `loadConfig` | Reads env vars, coerces types, collects all errors before throwing |
| `createLogger` | Pino logger factory; JSON in prod, pretty-print in dev |
| `makeHealthHandler` | Express-compatible health endpoint with per-check timeouts |
| `createJwtVerifier` | Cognito RS256 JWT verifier with JWKS auto-fetch |
| `requireJwt` | Express middleware; sets `req.jwtPayload` or returns 401 |
| `createCorsMiddleware` | Express CORS middleware |
| `createShutdownManager` | `SIGTERM`/`SIGINT` handler with ordered drain hooks |
| `requireServiceAuthRawHttp` | HMAC service-to-service auth for raw `http.createServer` consumers |

---

## Section 6 — Deploy

### Local / dev: Tilt + docker-compose

The primary local dev loop is docker-compose (see Section 2.3). Tilt is
configured in the gateway repo's `Tiltfile` and auto-detects shared backing
services. For a new app, add a `docker-compose.override.yml` that links your
service container to the `websocket-network` the gateway uses.

### Production: dc-k8s-operator

The `dc-k8s-operator` deploys platform workloads via Kubernetes CRDs. The
existing workload CRDs (`Workload`, `Application`, `ScalingPolicy`) handle
Deployments, Services, and HPA rules. The feature CRD subsystem
(`platform.connorhoehn.dev/v1alpha1`) described in Section 4 is a planned
extension of the same operator binary.

Current state (M1 phase): the operator is in cleanup — DC pin is being bumped
from v0.20 to v0.34, six dead controllers are being retired, and vocabulary
drift in the Workload kind is being fixed. Once M1 is closed, the operator is
the stable deploy target for all three deployables (gateway, platform-api,
message-queue).

For now, the recommended production path is:
1. Build a Docker image (each repo has a `Dockerfile`).
2. Apply the existing `k8s/` manifests in each repo with `kubectl apply`.
3. Watch for the operator CRD path to land in M2/M3.

---

## Section 7 — Where to learn more

| Resource | Location |
|---|---|
| Platform vision and 9-month roadmap | `.agent/VISION-2026-05-22.md` (gateway repo) |
| Feature CRD design | `dc-k8s-operator/docs/feature-crds-design.md` |
| FeatureBundle design | `event-catalog/docs/feature-bundles-design.md` |
| `realtime-modules` adoption guide | `realtime-modules/docs/ADOPTION-GUIDE.md` |
| `ui-components` demo app | `ui-components/` repo root — run `npm run storybook` |
| Gateway HTTP API routes | `.agent/wave6-research/` (channel publish, presence/chat/activity history) |
| DC consolidation audit | `.agent/dc-consolidation-audit-2026-05-19.md` |

---

## Section 8 — Maturity matrix

| Capability | Status | Notes |
|---|---|---|
| `GatewaySocketProvider` + `useWebSocket` | Shipped, stable | v0.7.0 |
| `useChat` / `usePresence` / `useReactions` / `useActivity` | Shipped in v0.7.0 (M1) | Previously advertised but missing; now real |
| `useCRDT` + `SharedTextEditor` | Shipped, stable | Yjs peer required |
| `useAgentStream` | Shipped v0.2.0+ | AG-UI v0.1.x with CUSTOM event workarounds |
| `service-runtime` v0.2.0 (JWT, CORS, shutdown, config loader) | M1 in progress | v0.1.29 is on npm today; v0.2.0 adds JWT + CORS + config loader |
| `ui-components` shell composites (AppShell, ChannelHeader, PresenceAvatars, etc.) | M1 in progress | v2.4.0 is stable; shell composite additions are M1 work |
| Feature CRDs (`ChatRoom`, `PresenceGroup`, `CollaborativeDocument`) | Partial — ChatRoom `spec.persistence.tableName` is LIVE | ChatRoom per-channel table routing shipped; PresenceGroup + CollaborativeDocument CRDs are M2/M3 |
| Operator feature-CRD reconciliation | Designed, not implemented | M2/M3 |
| FeatureBundles in event-catalog | Designed, not implemented | M2 |
| LVS video (self-hosted MediaSoup) | M1 path decision made (Path B) | 3–5 week integration; gateway uses VNL/IVS in production today |

The guide targets the stable surface that exists today (v0.7.0 hooks, v0.2.0
service-runtime) and the forward-looking CRD API so your code survives the
operator landing without changes. Sections marked M2/M3 are aspirational — use
the manual wiring callouts until the operator work closes.
