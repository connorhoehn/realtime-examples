# Working on the code

The repository holds the WebSocket gateway (`src/`), the React client (`frontend/`),
the CDK stacks and package (`lib/`, `bin/`, `cdk/`), a router that maps an organization
to its gateway cell (`cell-router/`), and the Helm charts and manifests (`helm/`,
`k8s/`).

## Run the pieces directly

`npm run dev` needs Redis on 6379 and DynamoDB Local on 8000. `docker compose -f
docker-compose.local.yml up --build redis dynamodb -d` starts both and needs
`managed-nosql-store` cloned next to this repository.

```bash
npm ci                    # gateway dependencies
npm run dev               # gateway and frontend together
npm run dev:gw            # gateway only
cd frontend && npm ci && npm run dev    # http://localhost:15174
```

The frontend links two packages from `live-video-streaming`, so clone that repository
next to this one before `npm ci` in `frontend/`.

## Build, test and lint

```bash
# gateway (repo root)
npm run build             # compile the server
npm test                  # unit tests
npm run test:integration  # integration tests
npm run lint
npm run check:types-sync  # pipeline types against the schema and, when they are
                          # checked out next to this repo, the sibling libraries

# frontend
cd frontend
npm run typecheck         # use this rather than a bare tsc --noEmit
npm run lint
npm test                  # Vitest
npm run build
npm run test:e2e          # Playwright
```

## Whole stack

`make dev-local` starts everything in containers and `make dev-local-stop` stops it;
[QUICKSTART.md](QUICKSTART.md) lists the repositories it builds. The end-to-end tests
expect a local Kubernetes instead: `colima start --kubernetes`, then
`tilt up --port=11350`. See [k8s/README.md](../k8s/README.md) and
[e2e/README.md](../e2e/README.md).

## Deploying the gateway stack

The stack (`bin/realtime-examples.ts`) needs `ACM_CERTIFICATE_ARN`, because the public
load balancer refuses plain HTTP, and an explicit development acknowledgement for its
built-in Redis, which has no AUTH or TLS:

```bash
ACM_CERTIFICATE_ARN=arn:aws:acm:... npx cdk deploy WebsockerGatewayStack -c insecureDevRedis=true
```

Other stacks synthesize without them under `-c deployTarget=none`. The reusable
constructs are a separate package, described in [cdk/README.md](../cdk/README.md).
