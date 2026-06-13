# syntax=docker/dockerfile:1
#
# cell-router image (cell-architecture Phase 1).
#
# The router is a tiny stateless service: read a shard key (orgId/userId),
# look up the owning cell via DC's ConsistentHashRing, return its wsUrl. Its
# only non-stdlib dependency is `distributed-core` (the hash ring) +
# `jsonwebtoken` (decode-only for the shard key). distributed-core is a PRIVATE
# github: pin, so every install stage needs SSH agent forwarding (same as the
# gateway Dockerfile).
#
# BUILD (do NOT need the frontend/npmrc secret the gateway needs — the router
# has no @connorhoehn registry deps):
#
#   # In-cluster amd64 (eks-builder) → push to ECR:
#   docker buildx build --platform linux/amd64 --ssh default \
#     -t <ecr-repo>/cell-router:<tag> --push cell-router/
#
#   # Local arm64 validation:
#   docker buildx build --builder colima --platform linux/arm64 --ssh default \
#     -t cell-router:dev --load cell-router/
#
# The chart's deployment image (k8s/helm/cell-router/values.yaml
# image.repository/tag) must point at the pushed <ecr-repo>/cell-router:<tag>.

# Stage 1: compile TypeScript → dist/.
FROM node:20-alpine AS build
RUN apk add --no-cache git openssh-client \
    && mkdir -p -m 0700 /root/.ssh \
    && ssh-keyscan github.com >> /root/.ssh/known_hosts
WORKDIR /app
COPY package*.json ./
# distributed-core is a private github: pin → SSH agent forwarding required.
# --ignore-scripts: no native rebuilds needed; --no-package-lock matches the
# gateway image's npm 10.x workaround for github:-pin transitive shapes.
RUN --mount=type=ssh npm install --ignore-scripts --no-package-lock
COPY tsconfig.json ./
COPY src/ ./src/
RUN npm run build && test -f dist/index.js

# Stage 2: production runtime — compiled JS + prod deps only.
FROM node:20-alpine
RUN apk add --no-cache curl git openssh-client \
    && mkdir -p -m 0700 /root/.ssh \
    && ssh-keyscan github.com >> /root/.ssh/known_hosts
RUN addgroup -g 1001 -S nodejs && adduser -S router -u 1001 -G nodejs
WORKDIR /app
COPY package*.json ./
RUN --mount=type=ssh npm install --only=production --ignore-scripts --no-package-lock \
    && npm cache clean --force
COPY --from=build /app/dist/ ./dist/
RUN chown -R router:nodejs /app
USER router
EXPOSE 8088
HEALTHCHECK --interval=30s --timeout=10s --start-period=10s --retries=3 \
    CMD curl -f http://localhost:8088/healthz || exit 1
CMD ["node", "dist/index.js"]
