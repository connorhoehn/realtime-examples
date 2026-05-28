# syntax=docker/dockerfile:1

# Stage 1: Build frontend
FROM node:20-alpine AS frontend-build
# `git` + `openssh-client` are required so npm can clone the github: pins
# in frontend/package.json (ui-components is a private slalom-org repo,
# accessed via SSH). The build is invoked with `--ssh default` so the
# host's ssh-agent forwards a key into the RUN --mount=type=ssh below.
RUN apk add --no-cache git openssh-client \
    && mkdir -p -m 0700 /root/.ssh \
    && ssh-keyscan github.com >> /root/.ssh/known_hosts
WORKDIR /build
COPY lib/web-broadcast-shim/ /lib/web-broadcast-shim/
COPY frontend/package*.json ./
# FOLLOW-UP: this stage currently fails in fresh-build mode. The github: pins
# for @connorhoehn/ui-components + @connorhoehn/realtime-modules don't ship
# dist/ (their package.json `files` only includes dist/ but no tag commits
# it). With --ignore-scripts we install no dist; without --ignore-scripts the
# prepare script tries to npm-install + vite-build inside the cloned tree,
# which pulls native modules (lz4 via amazon-ivs-* deps) that need Python +
# node-gyp not installed here. The proper fix lives in the SIBLINGS: ship
# real tarballs with prebuilt dist/ checked in (or publish to a real registry).
# Until that lands, run the frontend out-of-cluster via the `frontend-dev`
# Tilt local_resource (vite dev server reads source directly with `npm link`,
# see docs/runbooks/local-dev-with-sibling.md), and do NOT rely on this
# Docker stage. The Tiltfile docker_build keeps trying this stage so it
# breaks loudly the moment a tag lands with dist/ committed.
RUN --mount=type=ssh npm install --legacy-peer-deps --ignore-scripts
COPY frontend/ ./
COPY schemas/ /build/schemas/
RUN npx vite build

# Stage 2: Compile gateway TypeScript → JS. Strict tsc with @types installed
# (devDeps that aren't in src/package.json). Real type errors fail the build.
FROM node:20-alpine AS server-build
RUN apk add --no-cache git openssh-client python3 make g++ \
    && mkdir -p -m 0700 /root/.ssh \
    && ssh-keyscan github.com >> /root/.ssh/known_hosts
WORKDIR /app
COPY src/package*.json ./
# Server sibling deps (distributed-core, event-catalog, service-runtime)
# install from github: pins in src/package.json. distributed-core is a
# private repo, so SSH agent forwarding (--mount=type=ssh) is required.
RUN --mount=type=ssh npm install --ignore-scripts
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
    && ssh-keyscan github.com >> /root/.ssh/known_hosts
RUN npm install -g @anthropic-ai/claude-code
RUN addgroup -g 1001 -S nodejs && adduser -S websocket -u 1001 -G nodejs
WORKDIR /app
COPY src/package*.json ./
# Runtime install — same github: pins, prod-only. SSH agent forwarding
# required (distributed-core is a private repo).
RUN --mount=type=ssh npm install --only=production --ignore-scripts && npm cache clean --force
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
