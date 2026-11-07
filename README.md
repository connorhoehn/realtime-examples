# realtime-examples

A reference application for a realtime stack. It pairs a React frontend built on
`ui-components` and `realtime-modules` with a WebSocket gateway and its supporting
services, and it ships the AWS CDK constructs used to deploy them. The gateway
terminates WebSocket sessions, fans out events through Redis, and keeps durable
state in DynamoDB.

## What's in the repo

- `src/` - the WebSocket gateway: realtime fan-out, CRDT document sync, the pipeline bridge and call support.
- `frontend/` - the React + Vite web client.
- `cdk/` - the `@connorhoehn/realtime-examples-cdk` package of reusable CDK constructs.
- `lib/`, `bin/` - CDK stacks and the CDK app entry point for deploying the gateway to AWS.
- `cell-router/` - a thin router that maps an organization to the gateway cell that owns it.
- `k8s/`, `helm/` - Helm charts and manifests for local Kubernetes and cluster deployments.
- `docker/`, `config/` - Dockerfiles for the media and signaling services, plus environment presets.
- `lambdas/` - Lambda functions for activity logging, CRDT snapshots and outbox relay.
- `infra/`, `schemas/`, `contracts/` - the DynamoDB table manifest, the pipeline JSON Schema, and the produced-event snapshot.
- `monitoring/` - Prometheus alert rules and Grafana dashboards.
- `examples/` - an adopter quickstart, a durable middleware stack, and sample custom resources.
- `test/`, `e2e/` - Jest tests for the gateway, and Playwright end-to-end tests that run against the local cluster.
- `scripts/` - seed data, development helpers and consistency checks.
- `docs/` - guides, runbooks and reference notes (see Documentation below).

## Getting started

Prerequisites: Node.js 20 or later, Docker with Compose, and an SSH key with
GitHub access (several dependencies are installed from GitHub repositories).

Fastest path, the whole stack in containers:

```bash
make dev-local            # gateway, Redis, DynamoDB Local and the sibling services; no AWS account needed
make dev-local-stop       # stop it
```

The full walk-through, including the sibling repositories the compose stack
builds, is in [docs/QUICKSTART.md](docs/QUICKSTART.md).

Running the pieces directly:

```bash
npm install               # gateway dependencies
npm run dev               # gateway and frontend together (needs Redis and DynamoDB Local running)
npm run dev:gw            # gateway only

cd frontend
npm install
npm run dev               # Vite dev server on http://localhost:15174
```

Build, test and lint:

```bash
# gateway (repo root)
npm run build             # compile the server
npm test                  # unit tests
npm run test:integration  # integration tests
npm run lint              # lint (npm run lint:fix to fix)
npm run check:types-sync  # confirm shared types match the sibling libraries

# frontend
cd frontend
npm run typecheck         # use this rather than a bare tsc --noEmit
npm run lint
npm test                  # Vitest
npm run build
npm run test:e2e          # Playwright tests
```

Local Kubernetes with Tilt, which is what the end-to-end tests expect (see [k8s/README.md](k8s/README.md) and [e2e/README.md](e2e/README.md)):

```bash
colima start --kubernetes
tilt up --port=11350
```

## The cdk package

`cdk/` publishes `@connorhoehn/realtime-examples-cdk`. It exports the constructs
`ApplicationTables`, `DocumentWorkspaceServices`, `RedisService` and
`MessageQueueTask`, plus `dynamodb-schemas.json`, the manifest that
`ApplicationTables` reads. It has no runtime dependencies and expects
`aws-cdk-lib` and `constructs` as peers.

Other projects consume it as a packed tarball rather than from npm:

```bash
npm --prefix cdk run build                           # after editing lib/*.ts or infra/dynamodb-schemas.json
npm --prefix cdk pack --pack-destination <consumer>/vendor
```

The consumer then points a `file:vendor/...tgz` dependency at the tarball.

Deploying the gateway stack itself (`bin/realtime-examples.ts`) needs
`ACM_CERTIFICATE_ARN` (the public load balancer refuses plain HTTP) and, for
its built-in Redis, which has no AUTH or TLS, an explicit dev acknowledgement:

```bash
ACM_CERTIFICATE_ARN=arn:aws:acm:... npx cdk deploy WebsockerGatewayStack -c insecureDevRedis=true
```

Other stacks in the app synthesize without them under `-c deployTarget=none`. The
built output in `cdk/dist` is committed alongside the source. Details are in
[cdk/README.md](cdk/README.md).

## Related repositories

- [connorhoehn/realtime-modules](https://github.com/connorhoehn/realtime-modules) - server and client modules for chat, presence, CRDT documents, reactions and more.
- [connorhoehn/service-runtime](https://github.com/connorhoehn/service-runtime) - shared service runtime: auth, observability and request signing.
- [connorhoehnslalom/event-catalog](https://github.com/connorhoehnslalom/event-catalog) - the event schema registry library.
- [connorhoehnslalom/ui-components](https://github.com/connorhoehnslalom/ui-components) - the React component library the frontend is built on.
- [connorhoehn/live-video-streaming](https://github.com/connorhoehn/live-video-streaming) - the video streaming service used for calls and hangouts.
- [connorhoehn/distributed-core](https://github.com/connorhoehn/distributed-core) - clustering and coordination primitives used by the gateway.

The full local stack also builds `platform-api` and `message-queue` from sibling
checkouts; [docs/QUICKSTART.md](docs/QUICKSTART.md) lists them. The `cdk/`
package is vendored by [connorhoehnslalom/aws-agentcore](https://github.com/connorhoehnslalom/aws-agentcore).

## Documentation

- [docs/QUICKSTART.md](docs/QUICKSTART.md) - boot the whole stack locally and try each feature.
- [docs/guides/build-an-app.md](docs/guides/build-an-app.md) - build a new app on the platform libraries.
- [docs/guides/deploy-platform.md](docs/guides/deploy-platform.md) - deploy the platform to a local cluster.
- [docs/operations.md](docs/operations.md) - cross-repository health checks.
- [docs/chat-command-plugins.md](docs/chat-command-plugins.md) - add slash commands on the client and server.
- [docs/DOCUMENT-GRANTS.md](docs/DOCUMENT-GRANTS.md) - scoped, short-lived access to a single document.
- [docs/runbooks/](docs/runbooks/) - Docker build targets, Tilt recovery, working against a sibling checkout, and cluster credentials for pipeline steps.
- [cell-router/README.md](cell-router/README.md), [examples/adopter-quickstart/README.md](examples/adopter-quickstart/README.md), [examples/middleware-foundation/README.md](examples/middleware-foundation/README.md) - package and example READMEs.
- [CHANGELOG.md](CHANGELOG.md) - release history.
