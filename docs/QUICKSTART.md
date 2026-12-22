# Quick Start — 10 minutes to all features

You'll boot the entire platform locally and exercise:
- Chat
- Real-time collaborative document editing
- Agentic pipelines
- Video hangouts (LVS, self-hosted)

## Prerequisites

- Docker + Docker Compose
- Node 20+
- Git (every repository is public; no GitHub account, SSH key or token is needed)
- ~4 GB RAM
- Two browser windows (for testing multi-user features)

## Step 1 — Clone the platform (1 min)

All repos must live as siblings under one parent directory. The compose
file uses relative paths (`../message-queue`, `../live-video-streaming`, etc.).

```bash
cd ~/Projects
git clone https://github.com/connorhoehn/distributed-core.git
git clone https://github.com/connorhoehn/event-catalog.git
git clone https://github.com/connorhoehn/message-queue.git
git clone https://github.com/connorhoehn/managed-nosql-store.git
git clone https://github.com/connorhoehn/platform-api.git
git clone https://github.com/connorhoehn/realtime-modules.git
git clone https://github.com/connorhoehn/service-runtime.git
git clone https://github.com/connorhoehn/ui-components.git
git clone https://github.com/connorhoehn/live-video-streaming.git
git clone https://github.com/connorhoehn/realtime-examples.git
cd realtime-examples
```

## Step 2 — Boot the stack (5 min first time, 30 s after)

```bash
docker compose -f docker-compose.local.yml up --build
```

First run builds all images. Subsequent runs start in ~30 seconds.

Wait until every service reports healthy. Verify:

```bash
curl http://localhost:8080/health   # realtime-examples
curl http://localhost:3001/health   # platform-api
curl http://localhost:3003/api/health  # live-video-streaming (host:3003 → container:3001)
curl http://localhost:3010/health   # event-catalog
curl http://localhost:3002/health   # message-queue
```

All should return 200.

> **Port map**
> | Service | Host port |
> |---------|-----------|
> | realtime-examples | 8080 |
> | platform-api | 3001 |
> | live-video-streaming | 3003 |
> | event-catalog | 3010 |
> | message-queue | 3002 |
> | DynamoDB-local | 8000 |
> | Redis | 6379 |

## Step 3 — Seed sample data (10 sec)

```bash
./scripts/seed-all.sh
```

Creates demo ChatRoom, CollabDoc, Pipeline, and Hangout session records.
Auth is skipped (`SKIP_AUTH=true` with `INSECURE_DEV_MODE=true`) so no
credentials are needed for local dev. `SKIP_AUTH=true` is refused unless `INSECURE_DEV_MODE=true` is also set and the gateway listens on loopback (`BIND_HOST=127.0.0.1`); a container that must listen on its network address adds `INSECURE_DEV_MODE_ALLOW_NETWORK_BIND=true` instead. `NODE_ENV=production` refuses it outright.

## Step 4 — Start the frontend (30 sec)

The frontend runs host-side for hot-reload (not in Docker):

```bash
cd frontend
npm install
npm run dev
```

Frontend lives at **http://localhost:15174** (Vite dev server).

Before the first run, create `frontend/.env.local` (this skips the login form,
in development only):

```bash
VITE_WS_URL=ws://localhost:8080
VITE_PLATFORM_API_URL=http://localhost:3001
VITE_DEV_BYPASS_AUTH=true
VITE_DEV_ORGANIZATION_ID=dev-org
```

## Step 5 — Try each feature (3 min)

### Chat

Open **http://localhost:15174/chat-demo**

- Open the same URL in two browser tabs
- Type "hello" in tab 1
- See it appear in tab 2 in real-time
- Refresh tab 2 — history loads from the server

### Collaborative document editing

Open **http://localhost:15174/documents**, create a new document, then
open the same document URL in two browser tabs.

- Type in tab 1
- Characters appear in tab 2 within ~50 ms (CRDT sync over WebSocket)

A second demo is at **http://localhost:15174/collab-demo**.

### Pipelines

Open **http://localhost:15174/pipeline-demo**

- Click "Trigger hello-pipeline"
- Watch events stream in the right-hand panel

Or browse all pipelines at **http://localhost:15174/pipelines**.

### Video hangouts

Open **http://localhost:15174/hangout-demo** in two tabs and join the same
`video:demo-hangout` channel, or use the social tab at `/social`.

## Troubleshooting

### Gateway can't reach Redis

```
docker compose -f docker-compose.local.yml logs realtime-examples
```

Check that all containers are on `local-network` and Redis is healthy:

```bash
docker compose -f docker-compose.local.yml ps
```

### Chat works but no history

DynamoDB tables may not have been created. Re-run the seed script:

```bash
./scripts/seed-all.sh
```

Check tables exist:

```bash
curl http://localhost:8000/health
```

### Pipeline trigger returns 404

platform-api may still be starting (it waits for all dependencies):

```bash
curl http://localhost:3001/health
curl http://localhost:3001/api/capabilities/pipelines
```

If the second call returns an empty list, re-run the seed.

### No video in hangout

```bash
curl http://localhost:3003/api/health
```

- Browser must grant camera and microphone permission
- Both tabs must join the same `video:demo-hangout` channel

### Compose build fails with "build context not found"

All 10 repos must be siblings under the same parent directory. Re-check
that every `git clone` succeeded and the directories exist:

```bash
ls ~/Projects | grep -E "distributed-core|event-catalog|message-queue|managed-nosql-store|platform-api|realtime-modules|service-runtime|ui-components|live-video-streaming|realtime-examples"
```

## Shutting down

```bash
docker compose -f docker-compose.local.yml down
```

Add `-v` to also drop volumes (resets Redis and DynamoDB data):

```bash
docker compose -f docker-compose.local.yml down -v
```

## What's next

- [Build a new app guide](./guides/build-an-app.md)
- [Deploy to production](./guides/deploy-platform.md)
- [Operations runbook](./operations.md)
