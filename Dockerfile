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
#           --ssh default -t wsg-server-test .
#         # or via buildx:
#         docker buildx build --builder colima --platform linux/arm64 \
#           --target server-runtime --ssh default -t wsg-server-test --load .
#         # in-cluster (cellbuilder/eks-builder, amd64) — orchestrator pushes:
#         docker buildx build --builder cellbuilder --platform linux/amd64 \
#           --target server-runtime --ssh default -t <ecr-repo>:<tag> --push .
#
#       Note: NO --secret id=npmrc needed for backend-only — the @connorhoehn
#       registry token is only consumed by the frontend stage. Server stages
#       use github: pins over SSH agent forwarding (--ssh default).
#
#   (B) FULL SPA IMAGE (separate frontend/all-in-one image) — builds the real
#       Vite bundle into /public. Slower; only use when an SPA-serving image is
#       wanted. Build the default (final) target and flip the frontend stage:
#
#         docker buildx build --builder colima --platform linux/arm64 \
#           --build-arg FRONTEND_STAGE=frontend-build \
#           --secret id=npmrc,src=$HOME/.npmrc --ssh default \
#           -t wsg-frontend-test --load .
#         # in-cluster amd64:
#         docker buildx build --builder eks-builder --platform linux/amd64 \
#           --build-arg FRONTEND_STAGE=frontend-build \
#           --secret id=npmrc,src=$HOME/.npmrc --ssh default \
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
# For months this stage shipped a placeholder index.html because the build
# broke two ways. BOTH root causes were fixed upstream on 2026-06-10 by
# publishing the sibling libraries to GitHub Packages (npm.pkg.github.com)
# WITH a compiled dist/ tree. This stage now produces the production SPA.
#
# Historical breakages and how they're resolved:
#   1. `@connorhoehn/ui-components` + `@connorhoehn/realtime-modules`
#      github: *tags* didn't commit a dist/ tree.
#        - realtime-modules is now a registry pin (`0.15.0`) in
#          frontend/package.json — its npm.pkg.github.com tarball ships
#          dist/, resolved via the @connorhoehn scope mapping below + a
#          secret-mounted auth token (no node-gyp, no native rebuild).
#        - ui-components stays on its `github:#<sha>` pin, but that SHA
#          (2.37.0) DOES commit dist/, so `npm pack`/install lands compiled
#          output. The private repo is fetched via SSH agent forwarding
#          (`--mount=type=ssh`), same as the server stages.
#   2. `frontend/package-lock.json` carries `file:../../live-video-streaming/
#      packages/lvs-{client,react}` refs to sibling repos that sit ABOVE the
#      Docker build context. Those pins MUST stay in the working tree for the
#      Tilt dev loop (npm link), so we don't touch package.json on disk.
#      Instead, INSIDE this stage we rewrite the two lvs `file:` pins to
#      their published registry versions (`npm pkg set`) — lvs-client@0.4.2
#      and lvs-react@0.5.0 are on npm.pkg.github.com now — then regenerate
#      the lockfile with `npm install` (NOT `npm ci`: the committed lockfile
#      still encodes the file: refs, so it won't match the rewritten
#      package.json). The `@local-ivs/web-broadcast` shim and the
#      `@schemas/*` JSON live inside the gateway repo (lib/, schemas/) and
#      are COPYed into the context at the relative paths the file:/alias
#      refs expect.
#
# AUTH / SECRET REQUIREMENT (BuildKit only):
#   The @connorhoehn scoped registry needs a token. Pass the user-level
#   npmrc as a build secret — NEVER bake it into a layer:
#       --secret id=npmrc,src=$HOME/.npmrc
#   and SSH agent forwarding for the ui-components github: pin:
#       --ssh default
#   Full local (colima/arm64) validation build — select the local docker
#   builder explicitly if the default is the in-cluster eks-builder:
#       docker buildx build --builder colima --platform linux/arm64 \
#         --secret id=npmrc,src=$HOME/.npmrc --ssh default \
#         -t wsg-frontend-test --load .
#   In-cluster amd64 (eks-builder, the default builder) — orchestrator
#   pushes to ECR:
#       docker buildx build --platform linux/amd64 \
#         --secret id=npmrc,src=$HOME/.npmrc --ssh default \
#         -t <ecr-repo>:<tag> --push .
FROM node:20-alpine AS frontend-build
RUN apk add --no-cache git openssh-client \
    && mkdir -p -m 0700 /root/.ssh \
    && ssh-keyscan github.com >> /root/.ssh/known_hosts
# SSH connection multiplexing — see the long note in the server-build stage.
# Fewer github: pins reach this stage (most frontend deps come from the
# registry), so it is less exposed than the server stages — but the
# ui-components pin still resolves over SSH, so keep it consistent.
ENV GIT_SSH_COMMAND="ssh -o ControlMaster=auto -o ControlPath=/tmp/gh-%r@%h:%p -o ControlPersist=600"
WORKDIR /build
# In-repo deps that sit ABOVE frontend/ but inside the build context:
#   - lib/web-broadcast-shim  ← `file:../lib/web-broadcast-shim` pin
#   - schemas/                ← `@schemas` Vite alias (../schemas)
COPY lib/web-broadcast-shim/ ./lib/web-broadcast-shim/
COPY schemas/ ./schemas/
# Frontend source. .dockerignore keeps node_modules/dist/test-results out.
COPY frontend/ ./frontend/
WORKDIR /build/frontend
# Scope mapping: route @connorhoehn/* registry deps (realtime-modules, the
# rewritten lvs-* pins) to GitHub Packages. The auth token is injected from
# the secret-mounted npmrc into a build-only npmrc at install time (below)
# — it is never written to a persisted layer.
RUN printf '%s\n' '@connorhoehn:registry=https://npm.pkg.github.com' > .npmrc
# Rewrite the two lvs file: pins (above-context sibling repos) to their
# published registry versions. Leaves the working tree's package.json
# untouched; only mutates the copy inside this image layer. Then DELETE the
# lockfile: the committed package-lock.json still resolves both lvs deps to
# `file:` symlinks (it wins over the package.json version specs on install),
# which point at sibling paths that don't exist in-image — npm would link a
# dangling symlink and tsc fails with "Cannot find module
# '@connorhoehn/lvs-react'". Removing it forces a clean re-resolution of the
# rewritten pins against the registry (`npm install`, not `npm ci`).
RUN npm pkg set \
      'dependencies.@connorhoehn/lvs-client'=0.4.2 \
      'dependencies.@connorhoehn/lvs-react'=0.5.0 \
    && rm -f package-lock.json
# The committed lockfile still encodes the file: lvs refs, so it no longer
# matches the rewritten package.json — `npm ci` would fail. Regenerate with
# a fresh install. --legacy-peer-deps matches the project's resolution mode
# (pre-existing @tiptap/extension-mention peer skew). --ignore-scripts is
# REQUIRED: the ui-components github: pin commits a built dist/, so npm must
# NOT run its `prepare` script (that walks the whole dep tree and triggers a
# node-gyp rebuild of native `lz4` via amazon-ivs — Python/C-toolchain that
# isn't here, the original Stage-1 breakage). esbuild/vite ship their
# platform binaries via optionalDependencies (no postinstall build), so the
# bundler still works. Token via secret npmrc; SSH for the github: pin.
# Auth handling: BuildKit mounts the user npmrc as a read-only secret. Both
# the scope→registry mapping (cwd .npmrc) and the `_authToken` line must live
# in ONE npmrc that npm reads for THIS scope — splitting them across cwd +
# userconfig left scoped *metadata* requests unauthenticated (401). So we
# concatenate the secret token into a build-only userconfig under /tmp,
# combine it with the scope line, and point npm at it. The merged file is
# written inside the RUN's ephemeral layer and deleted before the layer is
# committed, so the token never persists in the image.
RUN --mount=type=secret,id=npmrc,target=/run/secrets/npmrc \
    --mount=type=ssh \
    cat /run/secrets/npmrc .npmrc > /tmp/build.npmrc \
    && { npm_config_userconfig=/tmp/build.npmrc \
         npm install --legacy-peer-deps --ignore-scripts; \
         status=$?; rm -f /tmp/build.npmrc; exit $status; }
RUN npm run build && test -f dist/index.html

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
RUN apk add --no-cache git openssh-client python3 make g++ \
    && mkdir -p -m 0700 /root/.ssh \
    && ssh-keyscan github.com >> /root/.ssh/known_hosts \
    && npm install -g npm@10
# Share ONE authenticated SSH connection across every git call npm makes.
#
# Load-bearing, not tidiness. npm resolves each github: pin with its own
# `git ls-remote`, and because the installs below run --no-package-lock it
# re-resolves from scratch every time — then git-dep *preparation* spawns a
# nested `npm install` per dep that resolves the whole graph AGAIN. That is
# hundreds of separate SSH handshakes to github.com in one RUN layer, and
# GitHub's SSH rate limit cuts them off partway through with
#   npm error An unknown git error occurred
#   npm error command git --no-replace-objects ls-remote ssh://git@github.com/...
#   npm error Connection closed by 140.82.112.3 port 22
# The named repo VARIES between runs (distributed-core one build,
# event-catalog the next), which is the tell that it is a connection budget
# and not an access problem — the misleading "Please make sure you have the
# correct access rights" in npm's output sends you hunting a key/permission
# bug that isn't there. `ssh -T git@github.com` and even 10 parallel
# ls-remotes succeed from inside the build; only the full install trips it.
#
# ControlMaster=auto makes the first connection a master that the rest
# multiplex over, so the whole install authenticates once. Measured cold:
# fails at 49s without this, installs 401 packages in 2m with it.
#
# ControlPersist must outlive the longest install in the stage. Keep the
# ControlPath in /tmp — $HOME is not writable in every stage.
ENV GIT_SSH_COMMAND="ssh -o ControlMaster=auto -o ControlPath=/tmp/gh-%r@%h:%p -o ControlPersist=600"
WORKDIR /app
COPY src/package*.json ./
# realtime-modules is a vendored tarball (src/vendor), pinned with a file: path.
COPY src/vendor/ ./vendor/
# Server sibling deps (distributed-core, event-catalog, service-runtime)
# install from github: pins in src/package.json. distributed-core is a
# private repo, so SSH agent forwarding (--mount=type=ssh) is required.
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
RUN --mount=type=ssh --mount=type=cache,target=/root/.npm npm ci --legacy-peer-deps --ignore-scripts --no-audit --no-fund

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
RUN apk add --no-cache curl git openssh-client python3 make g++ \
    && mkdir -p -m 0700 /root/.ssh \
    && ssh-keyscan github.com >> /root/.ssh/known_hosts \
    && npm install -g npm@10
# SSH connection multiplexing — see the long note in the server-build stage.
# This stage installs the SAME github: pins, so it hits the same GitHub SSH
# rate limit without it. Each stage needs its own ENV; they don't inherit.
ENV GIT_SSH_COMMAND="ssh -o ControlMaster=auto -o ControlPath=/tmp/gh-%r@%h:%p -o ControlPersist=600"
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
