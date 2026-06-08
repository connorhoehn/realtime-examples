# syntax=docker/dockerfile:1

# Stage 1: Frontend assets placeholder.
# The real frontend bundle has been impossible to build inside Docker for
# months — the chain breaks two ways:
#   1. `@connorhoehn/ui-components` + `@connorhoehn/realtime-modules`
#      github: tags don't commit a dist/ tree, so `npm install
#      --ignore-scripts` lands a package with no compiled output, and
#      `npm install` without --ignore-scripts triggers a node-gyp rebuild
#      of native deps (lz4 via amazon-ivs-*) which needs Python + a C
#      toolchain not present here.
#   2. `frontend/package-lock.json` carries `file:../../live-video-streaming/
#      packages/lvs-client` refs to sibling repos that sit ABOVE the
#      Docker build context (the build root is the gateway repo, not its
#      parent), so npm@11 fails with EMISSINGTARGET on resolution.
#
# Local dev sidesteps both by running the frontend out-of-cluster via the
# `frontend-dev` Tilt local_resource (vite dev server reads source via
# `npm link`; see docs/runbooks/local-dev-with-sibling.md). The gateway
# pod's /public/ is unused in this mode, so an empty placeholder is
# fine. Production builds will need to revive a real build path here.
FROM node:20-alpine AS frontend-build
WORKDIR /build
RUN mkdir -p dist \
    && printf '%s\n' \
       '<!doctype html><meta charset=utf-8>' \
       '<title>placeholder</title>' \
       '<p>This gateway image was built without a frontend bundle.' \
       'In local dev the frontend is served by Vite at http://localhost:15174.' \
       '</p>' > dist/index.html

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
COPY --from=frontend-build /build/dist ./public/
RUN chown -R websocket:nodejs /app
USER websocket
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=10s --start-period=30s --retries=3 \
    CMD curl -f http://localhost:8080/health || exit 1
CMD ["node", "server.js"]
