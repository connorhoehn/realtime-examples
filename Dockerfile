# syntax=docker/dockerfile:1

# Stage 1: Build frontend
FROM node:20-alpine AS frontend-build
WORKDIR /build
COPY lib/web-broadcast-shim/ /lib/web-broadcast-shim/
# Sibling ui-components synced by Tiltfile pre-build (see local('rsync ...')
# call in Tiltfile). Mounted at container root so frontend's
# `"file:../.ui-components"` resolves correctly from /build.
COPY .ui-components/ /.ui-components/
COPY frontend/package*.json ./
RUN npm install --legacy-peer-deps
COPY frontend/ ./
COPY schemas/ /build/schemas/
RUN npx vite build

# Stage 2: Production server
FROM node:20-alpine
RUN apk add --no-cache curl git openssh-client python3 make g++
RUN npm install -g @anthropic-ai/claude-code
RUN addgroup -g 1001 -S nodejs && adduser -S websocket -u 1001 -G nodejs
WORKDIR /app
COPY src/package*.json ./
RUN mkdir -p -m 0700 ~/.ssh && ssh-keyscan github.com >> ~/.ssh/known_hosts
RUN --mount=type=ssh \
    npm config set strict-ssl false && \
    npm install --only=production && npm cache clean --force
COPY src/ ./
COPY --from=frontend-build /build/dist ./public/
RUN chown -R websocket:nodejs /app
USER websocket
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=10s --start-period=30s --retries=3 \
    CMD curl -f http://localhost:8080/health || exit 1
CMD ["node", "server.js"]
