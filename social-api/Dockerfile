# syntax=docker/dockerfile:1
# distributed-core is a private git-URL dep — uses SSH agent forwarding
# via BuildKit (--ssh default) so npm can fetch it during build.
# strict-ssl=false needed because Colima intercepts TLS to codeload.github.com.

# Stage 1: Build TypeScript
FROM node:20-alpine AS build
RUN apk add --no-cache git openssh-client python3 make g++
WORKDIR /app
COPY package*.json ./
RUN mkdir -p -m 0700 ~/.ssh && ssh-keyscan github.com >> ~/.ssh/known_hosts
RUN --mount=type=ssh \
    npm config set strict-ssl false && \
    npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY src/ ./src/
RUN npx tsc --project tsconfig.build.json; test -f dist/index.js

# Stage 2: Runtime
FROM node:20-alpine
RUN apk add --no-cache curl git openssh-client python3 make g++ ripgrep
RUN addgroup -g 1001 -S nodejs && adduser -S socialapi -u 1001 -G nodejs
WORKDIR /app
COPY package*.json tsconfig.json tsconfig.build.json ./
RUN mkdir -p -m 0700 ~/.ssh && ssh-keyscan github.com >> ~/.ssh/known_hosts
# Full install (includes typescript) so Tilt live_update `npx tsc` works.
RUN --mount=type=ssh \
    npm config set strict-ssl false && \
    npm ci && npm cache clean --force
# Claude Code CLI for the 'claude-code' LLM provider — shells out to
# `claude -p` using OAuth creds mounted at /root/.claude in dev.
RUN npm install -g @anthropic-ai/claude-code && npm cache clean --force
COPY --from=build /app/dist ./dist/
COPY src/ ./src/
RUN chown -R socialapi:nodejs /app
USER socialapi
EXPOSE 3001
HEALTHCHECK --interval=30s --timeout=10s --start-period=30s --retries=3 \
    CMD curl -f http://localhost:3001/health || exit 1
CMD ["node", "dist/index.js"]
