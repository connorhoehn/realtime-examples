# Adopter quickstart — one-command local gateway

> **Step 0 of "stitch chat into a new app in 30 min".**
> Boots a complete local realtime-examples stack so your new app can just
> *point at a gateway* — no Tilt, no shared-services, no `DDB_TABLE_PREFIX`.

This stack runs:

| Service              | Purpose                                   | Host port |
| -------------------- | ----------------------------------------- | --------- |
| `redis`              | pub/sub fan-out backbone                  | `6379`    |
| `dynamodb`           | local DDB substrate (CRDT, chat history)  | `8000`    |
| `ddb-init`           | auto-creates DDB tables, then exits       | —         |
| `realtime-examples`  | the realtime WS backend                   | `8080`    |

Enabled feature services:
`chat · presence · cursor · reaction · crdt · subscribe · fileupload · notification`.
`SKIP_AUTH=true` (no Cognito) with `INSECURE_DEV_MODE=true` and
`INSECURE_DEV_MODE_ALLOW_NETWORK_BIND=true` (the gateway refuses SKIP_AUTH
without them), `NODE_ENV=development`. The port is published on loopback only.

---

## 1. Prerequisites

- **Docker** with Compose v2 (`docker compose version` ≥ 2.x). That's it.
- An **SSH key loaded in your agent** (`ssh-add -l` shows a key) — the gateway
  image is built from this repo and pulls `github:` pinned deps over SSH.
  Skip this if you supply a pre-built image via `GATEWAY_IMAGE` (see below).

## 2. Bring it up

From this directory:

```bash
DOCKER_BUILDKIT=1 docker compose -f docker-compose.adopter.yml up
```

First run builds the gateway image (backend-only `server-runtime` target — the
heavy Vite/tiptap frontend stage is skipped, so it's fast). Add `-d` to detach.

The stack is ready when the gateway healthcheck passes. Verify:

```bash
curl -f http://localhost:8080/health
```

### Gateway URL

```
ws://localhost:8080
```

That is the endpoint your app points at.

## 3. Connect an app

In your app, set the gateway URL and use the `@connorhoehn/realtime-modules`
client. Vite apps read it from `VITE_WS_URL`:

```bash
# your-app/.env.local
VITE_WS_URL=ws://localhost:8080
```

First, authorize the GitHub Packages registry (one-liner — needs a PAT with
`read:packages`):

```bash
echo "@connorhoehn:registry=https://npm.pkg.github.com" >> .npmrc
npm config set //npm.pkg.github.com/:_authToken "$GITHUB_TOKEN"
npm i @connorhoehn/realtime-modules
```

Then wire the provider + `useChat` (this is the whole integration):

```tsx
import { GatewaySocketProvider, useChat } from '@connorhoehn/realtime-modules/client';

const URL = import.meta.env.VITE_WS_URL;       // ws://localhost:8080

function ChatBox() {
  const { messages, sendMessage } = useChat('general');
  return (
    <>
      {messages.map((m) => <div key={m.id}>{m.text}</div>)}
      <button onClick={() => sendMessage('hello from my new app')}>Send</button>
    </>
  );
}

export default function App() {
  return (
    <GatewaySocketProvider url={URL} channel="general" features={['chat']}>
      <ChatBox />
    </GatewaySocketProvider>
  );
}
```

That's the full path: messages you send appear for every connected client on
the `general` channel, fanned out through the local gateway + Redis.

> For a fuller UI, layer `@connorhoehn/ui-components` composites
> (`<ChatPanel>`, `<PresenceAvatars>`, `<AppShell>`) on top of these hooks —
> see the gateway `frontend/` for reference wiring.

## 4. Tear down

```bash
docker compose -f docker-compose.adopter.yml down       # stop + remove
docker compose -f docker-compose.adopter.yml down -v     # also wipe DDB data
```

---

## Using a pre-built image (skip the build)

If you have a published gateway image, point at it and Compose won't build:

```bash
GATEWAY_IMAGE=<registry>/realtime-examples:<tag> \
  docker compose -f docker-compose.adopter.yml up
```

## How the DDB tables get created

`ddb-init` mounts this repo's canonical
[`k8s/scripts/init-dynamodb.sh`](../../k8s/scripts/init-dynamodb.sh)
read-only and runs it via the `amazon/aws-cli` image once DynamoDB is
reachable. The script is **referenced, not forked** — table definitions stay
in one place. It creates `crdt-snapshots`, `file-uploads`, chat/presence/social
tables, etc. (`ResourceInUseException` is treated as already-exists, so re-runs
are idempotent).

## Notes

- The gateway image is the **backend-only** target
  (`--target server-runtime`, `FRONTEND_STAGE=frontend-none`). No SPA is served
  by this container — your app's frontend is served separately and connects
  over the WS URL above. See the comment block at the top of the repo
  [`Dockerfile`](../../Dockerfile) for the two build modes.
- Scope is **local-dev only** — no CI/CD, no k8s. For the full multi-service
  stack (pipelines, collaborative docs, LVS hangouts) use
  `docker-compose.local.yml` at the repo root instead.
