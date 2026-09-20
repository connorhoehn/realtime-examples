# Durable middleware foundation

This example verifies the existing message-queue service against
managed-nosql-store's existing single-voter Raft mode, with Redis available
for MQ fanout. DC and realtime-modules are libraries, not separate services.
It is a local acceptance foundation for the gateway/platform deployment;
it does not start the application services or claim to validate the full stack.

## Build and run

Use sibling checkouts containing the documented fixes:

- managed-nosql-store `48bf834` or later (Raft startup + clean Linux build)
- distributed-core `ad0cec61` / `v0.46.1` (durable removal hooks + ESM loading)
- message-queue `1f1ef3e` (durable acknowledgements and the DC pin)

```bash
# From realtime-examples; private Git dependencies require a loaded SSH agent.
docker build --ssh default -t managed-nosql-store:foundation ../managed-nosql-store
docker build --ssh default -t message-queue:foundation ../message-queue
docker pull redis:7-alpine

export MNS_IMAGE=managed-nosql-store:foundation
export MQ_IMAGE=message-queue:foundation
export REDIS_IMAGE=redis:7-alpine
python3 examples/middleware-foundation/acceptance.py
```

The gate uses a fresh UUID-named Compose project, an internal network, no
published ports, and owned volumes. It tests HTTP publish, SIGKILL plus
replacement of MQ and MNS, receipt acknowledgement after MQ replacement,
absence of acknowledged messages after another replacement, and failed
acknowledgement during a store outage followed by retry of the same receipt. It exits
nonzero on failure, prints image IDs as evidence, and removes only its own
project. Images must already exist locally; the gate does not pull or build.
Pin registry digests in CI and retain the emitted image IDs with its results.

To retain a separate development project for integration:

```bash
docker compose -p realtime-foundation -f examples/middleware-foundation/compose.yml up -d --wait
```

Application containers must join its network and use `http://message-queue:3000`,
`http://dynamodb:8000`, and `redis://redis:6379`. MQ URLs are bare origins;
clients supply `/api/v1`. Do not use this profile as an override of the older
local stack: it has a different network/volume lifecycle. Do not merge volumes
from standalone MNS into Raft storage. Stop with `down` to retain data;
`down --volumes` deliberately deletes this project's persisted data.

## Verified boundary and remaining work

| Capability | Status |
| --- | --- |
| Ordinary queue bodies/configuration survive process replacement | Covered by container gate |
| Failed durable deletion reports failure, retains receipt for retry | Covered by MQ regressions and container outage test |
| Recovered receipt deletes the durable message body | Covered by container gate |
| MNS conditional put/update, write/delete recovery | Separate MNS `scripts/test-container-durability.py` gate |
| Exactly-once processing | Not provided; consumers must be idempotent |
| Preserving remaining visibility timeout across MQ restart | Not provided; hydrated bodies become pending |
| Concurrent MQ replicas | Unsupported by this profile; no message-level distributed fencing |
| Delays, FIFO deduplication and consumer-group shadow queues across restart | Not established; several paths remain in-memory |
| Redis document/state persistence | Not established by this gate; AOF everysec can lose recent writes |
| Authentication/ACLs | Disabled for the isolated test; production remains gated |
| Application tables/GSIs and gateway/platform bootstrap | Not part of this foundation; require a separate idempotent init job |
| Full realtime document authorization and snapshot persistence | Require library/adaptor acceptance before adoption |

MNS leadership gates MQ startup; an HTTP listener alone is insufficient.
Compose `service_healthy` waits for dependency health, while a future schema
initialization job must use `service_completed_successfully`.
See [Docker startup order](https://docs.docker.com/compose/how-tos/startup-order/)
and [internal networks](https://docs.docker.com/reference/compose-file/networks/#internal).

For AWS, reuse the DDB adapters with managed DynamoDB and task IAM grants.
Do not put MNS single-voter data on disposable Fargate task storage. MQ must
remain single-owner: `desiredCount: 1` alone does not prevent overlap during
an ECS rolling deployment. Until ownership fencing exists, a stop-before-start
deployment is required, with explicit availability impact. ECS uses
`minimumHealthyPercent` and `maximumPercent` to control deployment overlap:
[ECS rolling deployments](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/deployment-type-ecs.html).
This is a constraint for CDK implementation, not a production deployment recipe.
