# Docker build targets — backend-only vs. full SPA

The gateway `Dockerfile` is multi-stage and supports **two build modes**. Pick
the one that matches what you're deploying. The **default is backend-only**.

## TL;DR

| Image kind | Mode | Builds frontend stage? | Command |
|------------|------|------------------------|---------|
| **Cell / server** (realtime WS backend) | **backend-only (default)** | **No** | `--target server-runtime` |
| **SPA / all-in-one** (serves the web client) | full | Yes | `--build-arg FRONTEND_STAGE=frontend-build` |

## Why backend-only exists

Cell gateways are the **realtime WebSocket backend**. Clients connect from
outside the cluster and the SPA is served from a separate image, so the
gateway's `/public` directory is **unused** for cell/server deployments.

The frontend stage (`frontend-build`) runs a heavy Vite/tiptap/yjs
`npm install`, which was **reliably freezing** the in-cluster BuildKit
(`cellbuilder` / `eks-builder`) and blocking the last several cell-image
builds. Backend-only skips that stage entirely, so cell images build fast and
reliably.

`server.ts` serves `/public` lazily and fail-soft (it `fs.stat`s files at
request time and returns 404 when missing), so a missing or placeholder SPA
bundle **does not break boot** — only static GET requests 404, which is fine
for external WS clients.

## Mechanism

A global build-arg selects which stage supplies `/public`:

```dockerfile
ARG FRONTEND_STAGE=frontend-none          # default = placeholder
FROM ${FRONTEND_STAGE} AS frontend-dist   # runtime COPYs from here
```

- `frontend-none` — a tiny `alpine` stage that writes a placeholder
  `index.html`. **No Vite, no tiptap/yjs install.**
- `frontend-build` — the real Vite bundle (slow; the stage that was freezing).

Because BuildKit only resolves the stages a build actually references, the
default (`frontend-none`) means `frontend-build` is **never built**. Combined
with `--target server-runtime`, a server-targeted build is guaranteed to skip
the frozen frontend stage.

## Commands

### Backend-only (cell / server) — DEFAULT

No `--secret id=npmrc` needed (the @connorhoehn registry token is only used by
the frontend stage). SSH agent forwarding is still required for the server
stages' private github: pins (`distributed-core`).

**Local validation (colima / arm64):**

```bash
DOCKER_BUILDKIT=1 docker build --target server-runtime \
  --ssh default -t wsg-server-test .
# or via buildx:
docker buildx build --builder colima --platform linux/arm64 \
  --target server-runtime --ssh default -t wsg-server-test --load .
```

**In-cluster (orchestrator, amd64 → ECR):**

```bash
# cellbuilder (cell deployments):
docker buildx build --builder cellbuilder --platform linux/amd64 \
  --target server-runtime --ssh default -t <ecr-repo>:<tag> --push .

# eks-builder:
docker buildx build --builder eks-builder --platform linux/amd64 \
  --target server-runtime --ssh default -t <ecr-repo>:<tag> --push .
```

### Full SPA image (only when an SPA-serving image is wanted)

```bash
# local (colima / arm64):
docker buildx build --builder colima --platform linux/arm64 \
  --build-arg FRONTEND_STAGE=frontend-build \
  --secret id=npmrc,src=$HOME/.npmrc --ssh default \
  -t wsg-frontend-test --load .

# in-cluster (amd64 → ECR):
docker buildx build --builder eks-builder --platform linux/amd64 \
  --build-arg FRONTEND_STAGE=frontend-build \
  --secret id=npmrc,src=$HOME/.npmrc --ssh default \
  -t <ecr-repo>:<tag> --push .
```

## Verifying a backend-only build skipped the frontend stage

Build with `--progress=plain` and confirm there are **no** `[frontend-build ...]`
steps and **no** tiptap/yjs/vite `npm install` lines — only `frontend-none`,
`server-build`, and `server-runtime` stages should run:

```bash
docker buildx build --builder colima --platform linux/arm64 \
  --target server-runtime --ssh default --progress=plain \
  -t wsg-server-test --load . 2>&1 | grep -E '^\#[0-9]+ \[' | grep -oE '\[[a-z-]+'
# expect: [frontend-none, [server-build, [server-runtime  (NO [frontend-build)
```

## Boot smoke test (redis-less standalone)

```bash
docker run -d --name wsg-boot-test \
  -e SKIP_AUTH=true -e NODE_ENV=development \
  -e INSECURE_DEV_MODE=true -e INSECURE_DEV_MODE_ALLOW_NETWORK_BIND=true \
  -e COGNITO_REGION=us-east-1 -e COGNITO_USER_POOL_ID=local_dev_pool \
  -p 18080:8080 wsg-server-test
sleep 9
docker exec wsg-boot-test curl -sS -o /dev/null -w '%{http_code}\n' \
  http://localhost:8080/livez   # → 200 (process-only liveness)
# /ready and /health return 503 with no Redis/DDB — expected standalone fallback.
docker rm -f wsg-boot-test
```

`/livez` is a process-only probe (never checks dependencies), so 200 confirms
the gateway booted from the backend-only image without the SPA bundle.
