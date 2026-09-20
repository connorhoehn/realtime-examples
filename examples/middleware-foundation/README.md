# Durable middleware foundation

This example verifies the existing message-queue service against
managed-nosql-store's existing single-voter Raft mode, with Redis available
for MQ fanout. DC and realtime-modules are libraries, not separate services.
The optional `application` profile starts the existing gateway, platform API and
event-catalog registry service.
It validates selected durable application flows; media, authenticated deployment,
and the full feature matrix remain outside this gate.

## Build and run

Use sibling checkouts containing the documented fixes:

- managed-nosql-store `48bf834` or later (Raft startup + clean Linux build)
- distributed-core `ad0cec61` / `v0.46.1` (durable removal hooks + ESM loading)
- message-queue `160d0c0` (durable acknowledgements, readiness and bounded shutdown)
- realtime-modules `cb16b02` / `0.69.2` (snapshot commits, policy and cold-load fixes)
- event-catalog `947b5fb` / `0.6.5` (acknowledgement failure handling, pinned by both applications)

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
acknowledgement during a store outage followed by retry of the same receipt.
It also checks readiness/liveness separation, readiness recovery and successful
shutdown hooks on SIGTERM with an accepted message recovered after restart. It exits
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

## Application bootstrap and recovery

The schema initializer reads `infra/dynamodb-schemas.json` (51 application
tables), the same contract used by Tilt's `scripts/setup-dynamodb.sh`. It checks
existing primary keys and indexes, adds missing GSIs without replacing tables,
configures declared TTLs, and fails on mismatches or database errors. Startup
has bounded SDK timeouts and a readiness deadline. MQ and application services
wait for the init job to complete successfully. Re-running it is part of the gate.
MQ's adapter separately creates its own table in this local endpoint profile.

```bash
docker build --ssh default -f ../platform-api/Dockerfile -t platform-api:foundation ..
docker build --target server-runtime --ssh default -t realtime-examples:foundation .
docker build --ssh default -f ../event-catalog/Dockerfile -t event-catalog:foundation ..
export CATALOG_IMAGE=event-catalog:foundation
export PLATFORM_API_IMAGE=platform-api:foundation
export GATEWAY_IMAGE=realtime-examples:foundation
python3 examples/middleware-foundation/acceptance.py --application
```

Both application images now install their committed lockfiles and fail their
builds on TypeScript errors. The server manifest is `src/package.json`; its
compile-time dependencies are declared there and omitted in the runtime layer.
Base image tags and global development tools still need immutable release pins.
The optional frontend build remains a separate unresolved reproducibility path.

The application gate creates a team with an owner and General channel, replaces
the API/store, and reads them through the API. It also creates a document through
the gateway WebSocket protocol, applies binary Yjs content, saves a named
snapshot, kills/replaces gateway/store, deletes only that document's Redis
snapshot key, and checks both content and document metadata after reconnect.
Returned version timestamps must retrieve the exact saved bytes. A named save
after storage is interrupted must return an error; saving after recovery must
succeed. Corrupt cold snapshot bytes must produce a load error; after repairing
only those test bytes, reconnect must recover content without restarting the
gateway. The gateway client factory bounds connection/request timeouts and SDK
attempts so a disconnected store does not leave Save waiting indefinitely.
It uses development identities on the isolated network; it is not a production
authorization test. Catalog library consumers run inside the API, but the
registry service is included; media services are not started here. The registry
must recover a test declaration after replacement. A consumer using the API
image's installed catalog library must observe failed receipt deletion during
a store outage, preserve the handler's poison budget and process redelivery
successfully after recovery.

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
| Application tables/GSIs and gateway/platform bootstrap | 51-table init job plus application profile; repeated initialization tested |
| Realtime document persistence | Existing gateway/adapters recover snapshot and metadata with hot cache absent |
| Failed named snapshot save and retrievable version key | Covered through actual gateway wire protocol |
| Corrupt cold snapshot and load retry | Gateway protocol gate; storage outage covered by library regressions |
| Full document authorization | Collection/history policies still require deployment review |
| Catalog registry and consumer acknowledgement | Registry replacement and MQ outage/redelivery gate |
| MQ dependency readiness and graceful stop | Storage outage/recovery and completed lifecycle hooks covered |

MNS leadership gates MQ startup; an HTTP listener alone is insufficient.
Compose `service_healthy` waits for dependency health, and the schema
initialization job uses `service_completed_successfully`.
See [Docker startup order](https://docs.docker.com/compose/how-tos/startup-order/)
and [internal networks](https://docs.docker.com/reference/compose-file/networks/#internal).

For AWS, reuse the DDB adapters with managed DynamoDB and task IAM grants.
Do not put MNS single-voter data on disposable Fargate task storage. MQ must
remain single-owner: `desiredCount: 1` alone does not prevent overlap during
an ECS rolling deployment. Until ownership fencing exists, a stop-before-start
deployment is required, with explicit availability impact. Do not treat
`minimumHealthyPercent: 0` / `maximumPercent: 100` as writer fencing:
[maximumPercent counts RUNNING/PENDING tasks](https://docs.aws.amazon.com/AmazonECS/latest/APIReference/API_DeploymentConfiguration.html),
while a [STOPPING process can still run until its stop timeout](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/task-lifecycle-explanation.html).
Our inference is that safe replacement requires confirming the previous task
is STOPPED before starting its successor, or implementing storage-enforced
ownership fencing. This sequence has not been tested against AWS.
This is a constraint for CDK implementation, not a production deployment recipe.


## AWS table construct (synth only)

`lib/application-tables.ts` exposes an opt-in `ApplicationTables` construct
using the same JSON contract. Supply a required namespace, optionally select a
feature's tables, and inject existing `ITable` resources by logical table name.
New tables use on-demand billing, encryption, PITR, deletion protection and
retain-on-removal/replacement. Imported resources are referenced unchanged;
the caller must verify their schemas before deploying. The construct does not
change the existing default stacks or migrate existing data.

```ts
const tables = new ApplicationTables(scope, 'RealtimeData', {
  tablePrefix: 'orgiq-realtime-',
  tableNames: ['crdt-snapshots', 'crdt-documents'],
});
tables.grantReadWriteData(gatewayTask.taskRole, ['crdt-snapshots', 'crdt-documents']);
```

Choose logical names from the manifest. Pass the resulting table names to each
service's existing configuration; this construct does not claim every runtime
adapter supports arbitrary remapping. MQ's own `pk`/`sk` table is separate.
IAM grants are explicit per task/table set. ECS service composition, identities,
private routing and production service authentication are still pending. No
cloud resources were deployed by the synthesis tests.

Build application images one at a time before running acceptance. Concurrent
multi-stage installs plus the running stack exhausted the local Colima VM in
one audit run; that interrupted run is not passing evidence. The gate prints
its owned project name if Docker becomes unavailable during cleanup.
