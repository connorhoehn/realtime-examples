# syntax=docker/dockerfile:1

# =============================================================================
# TWO BUILD MODES — pick one. The default is BACKEND-ONLY.
# =============================================================================
#
#   (A) BACKEND-ONLY (cell / server images) — DEFAULT, fast, reliable.
#       Skips the frontend (Vite/tiptap/yjs) stage ENTIRELY. Cell gateways are
#       the realtime WS backend; clients connect from outside and the SPA is
#       served separately, so /public is unused. The heavy frontend npm-install
#       (tiptap/yjs) was freezing in-cluster buildkit and blocking cell builds.
#       Targeting `server-runtime` means BuildKit only resolves the stages that
#       target depends on — and with the default FRONTEND_STAGE=frontend-none
#       it depends on the tiny placeholder, NOT frontend-build. So the frozen
#       frontend stage NEVER runs.
#
#         # local (colima/arm64) validation:
#         DOCKER_BUILDKIT=1 docker build --target server-runtime \
#           -t wsg-server-test .
#         # or via buildx:
#         docker buildx build --builder colima --platform linux/arm64 \
#           --target server-runtime -t wsg-server-test --load .
#         # in-cluster (cellbuilder/eks-builder, amd64) — orchestrator pushes:
#         docker buildx build --builder cellbuilder --platform linux/amd64 \
#           --target server-runtime -t <ecr-repo>:<tag> --push .
#
#       No SSH key, token or build secret is needed: every github: pin is a
#       public repository, cloned over https.
#
#   (B) FULL SPA IMAGE (separate frontend/all-in-one image) — builds the real
#       Vite bundle into /public. Slower; only use when an SPA-serving image is
#       wanted. Build the default (final) target and flip the frontend stage:
#
#         docker buildx build --builder colima --platform linux/arm64 \
#           --build-arg FRONTEND_STAGE=frontend-build \
#           -t wsg-frontend-test --load .
#         # in-cluster amd64:
#         docker buildx build --builder eks-builder --platform linux/amd64 \
#           --build-arg FRONTEND_STAGE=frontend-build \
#           -t <ecr-repo>:<tag> --push .
#
# Mechanism: an ARG-parameterized `FROM ${FRONTEND_STAGE} AS frontend-dist`
# alias selects WHICH stage supplies /public. Default = frontend-none (a tiny
# placeholder), so the costly frontend-build stage is unreferenced and skipped
# unless you opt in with --build-arg FRONTEND_STAGE=frontend-build.
# =============================================================================

# GLOBAL ARG: must be declared before the first FROM so it is usable in the
# `FROM ${FRONTEND_STAGE}` alias below. Default = backend-only (placeholder).
ARG FRONTEND_STAGE=frontend-none

# Stage 1: Build the REAL frontend bundle (Vite → dist/).
#
# How the sibling libraries reach this stage:
#   1. `@connorhoehn/ui-components` + `@connorhoehn/realtime-modules` are the
#      tarballs in frontend/vendor/, compiled dist/ included.
#   2. `frontend/package-lock.json` carries `file:../../live-video-streaming/
#      packages/lvs-{client,react}` refs to a sibling repo that sits ABOVE the
#      Docker build context. This stage clones that public repo to the same
#      relative place, as CI does, so the committed lockfile installs as is.
#      Pick another branch or tag with `--build-arg LVS_REF=<ref>`.
FROM node:20-alpine AS frontend-build
ARG LVS_REF=main
# npm writes github: pins as git+ssh:// urls in the lockfile; the repos are public.
RUN apk add --no-cache git \
    && git config --global --add url."https://github.com/".insteadOf "ssh://git@github.com/" \
    && git config --global --add url."https://github.com/".insteadOf "git@github.com:" \
    && git clone --depth 1 --branch "$LVS_REF" https://github.com/connorhoehn/live-video-streaming.git /live-video-streaming
WORKDIR /build
# In-repo deps that sit ABOVE frontend/ but inside the build context:
#   - lib/web-broadcast-shim  ← `file:../lib/web-broadcast-shim` pin
#   - schemas/                ← `@schemas` Vite alias (../schemas)
COPY lib/web-broadcast-shim/ ./lib/web-broadcast-shim/
COPY schemas/ ./schemas/
# `npm run build` fetches the camera-effects models through this script.
COPY scripts/fetch-media-effects-assets.mjs ./scripts/
# Frontend source. .dockerignore keeps node_modules/dist/test-results out.
COPY frontend/ ./frontend/
WORKDIR /build/frontend
# --legacy-peer-deps matches the project's resolution mode (pre-existing
# @tiptap/extension-mention peer skew). --ignore-scripts: nothing here needs an
# install script; esbuild/vite ship platform binaries as optionalDependencies,
# and a native lz4 rebuild has no toolchain in this image.
RUN npm ci --legacy-peer-deps --ignore-scripts --no-audit --no-fund
# Vite needs more than Node's default 2 GB heap here.
RUN NODE_OPTIONS=--max-old-space-size=4096 npm run build && test -f dist/index.html

# Stage 1b: Placeholder frontend (DEFAULT source for /public).
#
# Cheap, dependency-free stage that emits a minimal dist/index.html so the
# runtime stage has SOMETHING to COPY into /public without ever running the
# heavy Vite/tiptap/yjs frontend-build. server.ts serves /public lazily and
# fail-soft (fs.stat at request time → 404 when a file is missing), so even an
# empty/placeholder bundle does NOT break boot — clients are external WS peers
# and don't need the SPA from the cell gateway. This stage is what
# FRONTEND_STAGE points at by default.
FROM alpine AS frontend-none
WORKDIR /build/frontend/dist
RUN printf '%s\n' \
    '<!doctype html><html lang="en"><head><meta charset="utf-8">' \
    '<meta name="viewport" content="width=device-width,initial-scale=1">' \
    '<title>realtime-examples</title></head><body>' \
    '<main><h1>realtime-examples</h1>' \
    '<p>Realtime WebSocket backend. This cell/server image ships no SPA bundle' \
    ' (backend-only build). The web client is served from a separate image.</p>' \
    '</main></body></html>' > index.html

# Frontend source selector. Default = frontend-none (placeholder, no Vite).
# Override with `--build-arg FRONTEND_STAGE=frontend-build` to bundle the real
# SPA. BuildKit only resolves the stage this alias resolves to, so the default
# leaves frontend-build (the slow/freezing stage) entirely unbuilt. The ARG is
# declared globally (top of file) — re-stated here as a no-op for readability;
# the global default is what takes effect in the FROM.
FROM ${FRONTEND_STAGE} AS frontend-dist

# Stage 2: Compile gateway TypeScript → JS. Strict tsc with @types installed
# (devDeps that aren't in src/package.json). Real type errors fail the build.
FROM node:20-alpine AS server-deps
RUN apk add --no-cache git python3 make g++ \
    && npm install -g npm@10
# npm writes github: pins as git+ssh:// urls in the lockfile. The repositories
# are public, so git fetches them over https: no SSH key, and none of GitHub's
# SSH connection limit, which used to cut large installs off partway.
RUN git config --global --add url."https://github.com/".insteadOf "ssh://git@github.com/" \
    && git config --global --add url."https://github.com/".insteadOf "git@github.com:"
WORKDIR /app
COPY src/package*.json ./
# realtime-modules is a vendored tarball (src/vendor), pinned with a file: path.
COPY src/vendor/ ./vendor/
# Server sibling deps (distributed-core, event-catalog, service-runtime)
# install from github: pins in src/package.json.
#
# READ THIS BEFORE REPINNING A SIBLING. The gateway image is built from
# src/package.json, NOT the root package.json — they carry independent pins
# and drift apart silently. Repinning only the root looks correct locally
# (root node_modules resolves, tsc passes, tests pass) while the image keeps
# installing the old SHA. Worse, because this COPY layer never changes, the
# npm install below is a cache HIT, so Tilt reports a successful build and
# redeploys a byte-identical image — the pod crashloops on the very symptom
# you thought you fixed. Cost a full debug cycle on 2026-08-29, when
# ./content was added to distributed-core: root said a23756e5, src/ still
# said b6f38f57. Repin BOTH, or confirm the image digest actually changed.
# The committed server lockfile includes compile-only dev dependencies.
# Install one exact graph; production uses the same lock with dev omitted.
RUN --mount=type=cache,target=/root/.npm npm ci --legacy-peer-deps --ignore-scripts --no-audit --no-fund

# Production node_modules come from THIS install, pruned — not from a second
# `npm ci --omit=dev` in the runtime stage (NFR #99). BuildKit runs
# independent stages concurrently, and every github: dep with a build/prepare
# script makes npm spawn a full nested `npm install` (devDependencies too,
# `--ignore-scripts` notwithstanding — pacote's git fetcher always prepares).
# Two stages installing at once was ~20 nested installs, 7 GB of the 12 GB
# colima VM, and the global OOM killer took Redis, MNS and buildkitd with it
# (dmesg, 2026-09-23 12:10Z). This stage depends only on the install layer, so
# a source-only change reuses it from cache.
FROM server-deps AS server-prod-deps
RUN npm prune --omit=dev --legacy-peer-deps --ignore-scripts --no-audit --no-fund

FROM server-deps AS server-build
COPY tsconfig.json tsconfig.server.json ./
COPY src/ ./src/
# Type errors must fail the image build, not be hidden by transpilation.
RUN npx tsc --project tsconfig.server.json && test -f dist/server.js

# Stage 3: Production runtime — compiled JS only, no TS toolchain.
# Named `server-runtime` so `--target server-runtime` builds the gateway
# WITHOUT pulling in the frontend-build stage (see header). It is also the
# final/default stage, so a plain `docker build .` (no --target) produces the
# same backend-only image when FRONTEND_STAGE is left at its default.
FROM node:20-alpine AS server-runtime
RUN apk add --no-cache curl git python3 make g++ \
    && npm install -g npm@10
RUN npm install -g @anthropic-ai/claude-code
RUN addgroup -g 1001 -S nodejs && adduser -S websocket -u 1001 -G nodejs
WORKDIR /app
COPY src/package*.json ./
# Prod-only deps, pruned from the build stage's single install (see
# server-prod-deps above for why there is no second `npm ci` here).
COPY --from=server-prod-deps /app/node_modules ./node_modules/
# Flatten compiled dist/ into /app so server.js lives at /app/server.js
# (matches src/package.json "main" and the CMD below).
COPY --from=server-build /app/dist/ ./
# /public source is FRONTEND_STAGE-selected: placeholder by default (backend-
# only), or the real Vite bundle when FRONTEND_STAGE=frontend-build.
COPY --from=frontend-dist /build/frontend/dist ./public/
RUN chown -R websocket:nodejs /app
# The document-grants profile mounts a named volume (or an EFS access point) at
# FILEUPLOAD_BLOB_DIR. Docker seeds a FRESH named volume from the image's
# directory, ownership included — and creates it root-owned when the image has
# no such directory, so every blob write failed with EACCES while the service
# still reported healthy. Create it owned by the runtime user.
# /var/lib/gateway-uploads is the fileupload module's DEFAULT_BLOB_DIR — the
# directory a deployment that sets no FILEUPLOAD_BLOB_DIR writes to. It was
# never created, and uid 1001 cannot mkdir under root-owned /var/lib, so
# every PUT /api/uploads/:id answered 500 EACCES and no attachment could send.
RUN mkdir -p /var/lib/document-uploads /var/lib/gateway-uploads \
    && chown websocket:nodejs /var/lib/document-uploads /var/lib/gateway-uploads
# An unset NODE_ENV counts as production for every security decision; the
# local compose files and the Tilt/dev overlays override it explicitly.
ENV NODE_ENV=production
USER websocket
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=10s --start-period=30s --retries=3 \
    CMD curl -f http://localhost:8080/health || exit 1
CMD ["node", "server.js"]
