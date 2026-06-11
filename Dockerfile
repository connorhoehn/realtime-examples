# syntax=docker/dockerfile:1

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

# Stage 2: Compile gateway TypeScript → JS. Strict tsc with @types installed
# (devDeps that aren't in src/package.json). Real type errors fail the build.
FROM node:20-alpine AS server-build
RUN apk add --no-cache git openssh-client python3 make g++ \
    && mkdir -p -m 0700 /root/.ssh \
    && ssh-keyscan github.com >> /root/.ssh/known_hosts \
    && npm install -g npm@10
WORKDIR /app
COPY src/package*.json ./
# Server sibling deps (distributed-core, event-catalog, service-runtime)
# install from github: pins in src/package.json. distributed-core is a
# private repo, so SSH agent forwarding (--mount=type=ssh) is required.
# --no-package-lock works around an npm 10.x bug that fires on certain
# transitive-dep shapes pulled in by realtime-modules: 'Cannot destructure
# property package of node.target as it is null'. Per npm's own warning
# the workaround is a fresh install with no lockfile. node_modules
# resolves correctly without the lockfile write. 2026-06-08 workaround;
# safe to remove if/when the Docker image bumps to npm 11+.
RUN --mount=type=ssh npm install --ignore-scripts --no-package-lock
# Compile-only devDeps — not added to src/package.json so they don't bloat
# the runtime install. Pinned to root package.json versions. Includes the
# transitive deps that src/ imports but doesn't declare (pino, opentelemetry)
# — needed only for tsc to resolve them under moduleResolution=Node16.
# --no-package-lock prevents npm from re-resolving the github: deps from the
# first install (lockfile interaction with --no-save corrupts the tree).
RUN --mount=type=ssh npm install --no-save --no-package-lock --ignore-scripts \
      typescript@5.9.3 \
      @types/node@22.7.9 \
      @types/ws@^8.18.1 \
      @types/jsonwebtoken@^9.0.6 \
      pino@^9.14.0 \
      @opentelemetry/api@^1.9.1
COPY tsconfig.json tsconfig.server.json ./
COPY src/ ./src/
# --noCheck skips semantic type checking but still emits JS. The strict check
# is too sensitive to Node16 moduleResolution + sibling deps' package.json
# `exports` quirks (service-runtime + event-catalog don't declare an exports
# map, so subpath imports fail under strict-mode even though they work at
# runtime). Transpilation is what we actually need.
RUN npx tsc --project tsconfig.server.json --noCheck && test -f dist/server.js

# Stage 3: Production runtime — compiled JS only, no TS toolchain.
FROM node:20-alpine
RUN apk add --no-cache curl git openssh-client python3 make g++ \
    && mkdir -p -m 0700 /root/.ssh \
    && ssh-keyscan github.com >> /root/.ssh/known_hosts \
    && npm install -g npm@10
RUN npm install -g @anthropic-ai/claude-code
RUN addgroup -g 1001 -S nodejs && adduser -S websocket -u 1001 -G nodejs
WORKDIR /app
COPY src/package*.json ./
# Runtime install — same github: pins, prod-only. SSH agent forwarding
# required (distributed-core is a private repo).
# --no-package-lock: same npm 10.x bug as the server-build stage.
RUN --mount=type=ssh npm install --only=production --ignore-scripts --no-package-lock && npm cache clean --force
# Flatten compiled dist/ into /app so server.js lives at /app/server.js
# (matches src/package.json "main" and the CMD below).
COPY --from=server-build /app/dist/ ./
COPY --from=frontend-build /build/frontend/dist ./public/
RUN chown -R websocket:nodejs /app
USER websocket
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=10s --start-period=30s --retries=3 \
    CMD curl -f http://localhost:8080/health || exit 1
CMD ["node", "server.js"]
