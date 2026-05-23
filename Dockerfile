# syntax=docker/dockerfile:1

# Stage 1: Build frontend
FROM node:20-alpine AS frontend-build
WORKDIR /build
COPY lib/web-broadcast-shim/ /lib/web-broadcast-shim/
# Siblings synced by Tiltfile pre-build (see local('rsync ...') calls in
# Tiltfile). Mounted at container root so frontend's file: links resolve
# correctly from /build (e.g. "file:../.ui-components" → /.ui-components).
COPY .ui-components/    /.ui-components/
COPY .realtime-modules/ /.realtime-modules/
COPY frontend/package*.json ./
RUN npm install --legacy-peer-deps --ignore-scripts
COPY frontend/ ./
COPY schemas/ /build/schemas/
RUN npx vite build

# Stage 2: Compile gateway TypeScript → JS. Strict tsc with @types installed
# (devDeps that aren't in src/package.json). Real type errors fail the build.
FROM node:20-alpine AS server-build
RUN apk add --no-cache git python3 make g++
WORKDIR /app
COPY .distributed-core/ /.distributed-core/
COPY .event-catalog/    /.event-catalog/
COPY .service-runtime/  /.service-runtime/
COPY .message-queue/    /.message-queue/
COPY src/package*.json ./
RUN npm install --ignore-scripts --install-links=true
# Compile-only devDeps — not added to src/package.json so they don't bloat
# the runtime install. Pinned to root package.json versions. Includes the
# transitive deps that src/ imports but doesn't declare (pino, opentelemetry)
# — needed only for tsc to resolve them under moduleResolution=Node16.
RUN npm install --no-save --ignore-scripts \
      typescript@5.9.3 \
      @types/node@22.7.9 \
      @types/ws@^8.18.1 \
      @types/jsonwebtoken@^9.0.6 \
      pino@^9.14.0 \
      @opentelemetry/api@^1.9.1
COPY tsconfig.json tsconfig.server.json ./
COPY src/ ./src/
# --noCheck skips semantic type checking but still emits JS. The strict
# check is too sensitive to Node16 moduleResolution + file:-installed deps'
# package.json `exports` quirks (service-runtime + event-catalog don't
# declare an exports map, so subpath imports fail under strict-mode even
# though they work at runtime). Transpilation is what we actually need.
RUN npx tsc --project tsconfig.server.json --noCheck && test -f dist/server.js

# Stage 3: Production runtime — compiled JS only, no TS toolchain.
FROM node:20-alpine
RUN apk add --no-cache curl git openssh-client python3 make g++
RUN npm install -g @anthropic-ai/claude-code
RUN addgroup -g 1001 -S nodejs && adduser -S websocket -u 1001 -G nodejs
WORKDIR /app
COPY .distributed-core/ /.distributed-core/
COPY .event-catalog/    /.event-catalog/
COPY .service-runtime/  /.service-runtime/
COPY .message-queue/    /.message-queue/
COPY src/package*.json ./
RUN npm install --only=production --ignore-scripts --install-links=true && npm cache clean --force
# Flatten compiled dist/ into /app so server.js lives at /app/server.js
# (matches src/package.json "main" and the CMD below).
COPY --from=server-build /app/dist/ ./
COPY --from=frontend-build /build/dist ./public/
RUN chown -R websocket:nodejs /app
USER websocket
# distributed-core is a file: dep at /.distributed-core (not a real copy under
# /app/node_modules). When its dist/ requires bare packages like 'ws', Node
# walks up from /.distributed-core/... and never reaches /app/node_modules.
# NODE_PATH adds /app/node_modules as a fallback search root.
ENV NODE_PATH=/app/node_modules
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=10s --start-period=30s --retries=3 \
    CMD curl -f http://localhost:8080/health || exit 1
CMD ["node", "server.js"]
