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
- message-queue `46fd5e0` (durable acknowledgements, readiness, shutdown and service authentication)
- service-runtime `7a0e338` / `0.4.0` (HTTP request-bound HMAC helpers)
- realtime-modules `c89571e` / `0.69.3` (snapshot commits, policy, cold loads and subscription admission)
- event-catalog library `21a2cc2` / `0.7.0` (per-request signing), server
  `63495a4` / `0.7.1` (required production registry authentication)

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
export MQ_SERVICE_AUTH_SECRET="$(openssl rand -hex 32)"
export EVENT_CATALOG_AUTH_TOKEN="$(openssl rand -hex 32)"
docker compose -p realtime-foundation -f examples/middleware-foundation/compose.yml up -d --wait
```

Application containers must join its network and use `http://message-queue:3000`,
`http://dynamodb:8000`, and `redis://redis:6379`. MQ URLs are bare origins;
clients supply `/api/v1`. Do not use this profile as an override of the older
local stack: it has a different network/volume lifecycle. Do not merge volumes
from standalone MNS into Raft storage. Stop with `down` to retain data;
`down --volumes` deliberately deletes this project's persisted data.

## Application bootstrap and recovery

The schema initializer reads `infra/dynamodb-schemas.json` (52 application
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
This profile enables gateway ownership routing with one expected gateway.
An authorized document subscription claims its room through the existing DC
ownership service before joining. Concurrent local subscribers share the claim;
failed claims can be retried. Rejected subscriptions must not hydrate documents
or send success. Snapshot writes reject unknown/nonlocal ownership and failed
bootstrap while retaining dirty state. This is admission checking, not storage
fencing: already admitted writes can finish after a handoff. A configured fleet
cannot auto-claim unassigned rooms here, and a remote owner rejects local document
admission; owner selection and forwarding remain prerequisites for that deployment.
MQ runs with production authentication enabled; the gate creates an ephemeral
receiver-specific secret when none is supplied. Unsigned HTTP and WebSocket
requests must be rejected; signed requests must succeed. A separate network-free
container must refuse startup without production credentials. Application user
identities remain development-only, so this is not complete user authorization. Catalog library consumers run inside the API, but the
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
| MQ service authentication | Production configuration, unsigned HTTP/WS rejection and signed application recovery covered; fine-grained ACLs remain open |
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
private routing and application user authorization are still pending. No
cloud resources were deployed by the synthesis tests.

Build application images one at a time before running acceptance. Concurrent
multi-stage installs plus the running stack exhausted the local Colima VM in
one audit run; that interrupted run is not passing evidence. The gate prints
its owned project name if Docker becomes unavailable during cleanup.

MQ callers use `MQ_SERVICE_AUTH_SECRET`, separate from the gateway's inbound
service key. Platform API catalog operations, gateway catalog operations and
its pipeline subscriber sign each method/path/query/body. The receiver's
allowlist names these trusted backend callers; it is not per-user authorization.
Never deliver this secret to browser clients. The HMAC lifetime limits exposure
but permits identical-request replay within its window, so mutations and event
handlers still need idempotency. For cloud deployment inject Secrets Manager
references and use private/TLS transport; this profile uses an isolated network.

The catalog image disables dependency lifecycle scripts in both install stages.
Its Git dependencies ship tracked dist, and this service still compiles strictly.
Recursive Git prepare installs were measured consuming the VM's memory even
with a single Docker build; skipping those rebuilds is part of reproducibility.

## MQ task definition (synth only)

`lib/message-queue-task.ts` supplies the opt-in `MessageQueueTask` construct.
Inject the existing MQ table (`pk`/`sk` strings, `ttl` expiry), ECR repository
and immutable digest, Secrets Manager key, explicit caller IDs and image CPU
architecture. It grants the task access to that table, grants image/secret
access to the execution role, injects the secret by reference, uses retained
logs, defines the ECS liveness probe explicitly and allows a 60-second stop.
An optional Redis URL also comes from Secrets Manager. No local credentials or
DynamoDB endpoint override are emitted. Schema validation remains disabled
until a reachable catalog and its policy are composed explicitly.

It deliberately produces no ECS service, scaling rule, network or load balancer.
That is an unfinished ownership boundary, not a cloud deployment recipe:
scheduling MQ concurrently remains unsupported. A service controller must
confirm the previous process has stopped, or a future store fencing protocol
must reject stale owners. Provide private networking, managed DynamoDB with
retention/PITR, service discovery and authenticated routing when composing it.
No AWS apply was performed. See the earlier stop-before-start constraint.

The probe is declared in the task because
[ECS does not inherit image-only health checks](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/healthcheck.html).
Secrets use [execution-role injection](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/specifying-sensitive-data-tutorial.html),
not literal values in CloudFormation environment variables.

The registry also runs in production mode with its existing bearer middleware
enabled. Unsigned registry mutations must fail, configured producer registration
must work, and an unconfigured production registry must refuse startup before
opening dependencies. The gate generates an ephemeral registry token separately
from the MQ secret. API and gateway reuse the catalog library's existing
`EVENT_CATALOG_AUTH_TOKEN` support. Registry reads and observability remain
private-network surfaces; this is not per-user catalog authorization.

The existing Tilt development path explicitly sets MQ `NODE_ENV=development`
so its unsigned local callers keep working. It is separate from this authenticated
acceptance profile. The older MQ Helm 3/5-node presets describe a retired Raft
topology and are not a supported production deployment path for today's
single-owner queue. No Kubernetes or AWS apply command was run in this audit.

The authenticated document extension, including the package-exported CDK composition and durable upload volume, is documented in [DOCUMENT-WORKSPACE.md](DOCUMENT-WORKSPACE.md). The earlier 51-table acceptance snapshot above predates the added file-uploads schema.

## Durable result and realtime projection (C9)

`--durable-result` swaps the store for actual DynamoDB Local persisted to an
owned volume (`compose.durable-result.yml`), runs message-queue on its
transactional `ddb-v2` store as `durable-single` with `NODE_ENV=production`
(message-queue 0.5.2+; `MQ_PROFILE=local-ephemeral MQ_NODE_ENV=development`
for older images) and starts platform-api in
`PLATFORM_RUNTIME_PROFILE=durable` with the work-graph pipeline on. It drives
platform-api's own code through `durable-result-probe.cjs`, mounted into the
platform-api container:

```
source publisher -> transactional outbox -> outbox drainer -> MQ (ddb-v2)
  -> work-graph consumer -> conditional projection commit + its outbox row
  -> projection-changed durable event + Redis signal
  -> gateway replay -> a reader's WebSocket
```

The probe only injects source records and reads authoritative rows. The gate
checks one event marker per business event, contiguous projection revisions
and no pending source outbox rows after each boundary:

- steady state;
- broker SIGKILL: `/health` 503 on `feature:event-catalog`, outbox rows wait, a
  replaced broker drains them;
- consumer SIGKILL and replacement mid-stream;
- redelivery of an already-committed event (the lost-ACK case) twice;
- store SIGKILL: `/health` 503 on `dynamodb`, publishes refused rather than
  dropped, rows survive the store restart;
- a stale completion refused by the conditional commit with rows unchanged;
- a durable `work-graph.projection.changed.v1` for every revision, drained by
  the gateway's consumer and re-broadcast on Redis (a gateway-published signal
  per revision; the queue and its DLQ end empty), and the Redis signal at the
  final revision;
- an undeclared durable profile refuses to start (exit 2);
- a WebSocket reader (`work-graph-ws-client.cjs`, its own container): snapshot
  over platform-api's HTTP route, then the gateway stream from its signed
  cursor. Its watermarks must form one contiguous chain to the final revision
  across every kill above and a gateway SIGKILL (it reconnects with its last
  cursor; the replay carries what it missed), and in steady state it must catch
  up within 10 s of the commit, under the gateway's 30 s safety poll.

`MQ_REPLICAS=2` (message-queue 0.5.3+) runs two brokers behind the one
service name as `durable-replicated`. Each is SIGKILLed in turn and the
survivor must finish the accepted events and the reader's revisions while the
victim is down; every replica must have served receives.

```bash
export MQ_IMAGE=message-queue:<tested tag>
export PLATFORM_API_IMAGE=platform-api:<tested tag>
export GATEWAY_IMAGE=realtime-examples:<tested tag>   # --target server-runtime
export REDIS_IMAGE=redis:7-alpine
export DDB_LOCAL_IMAGE=amazon/dynamodb-local@sha256:ff89bd48ff32cd8d9be5fee8873b65b8854dc408f1afe881be6eb00247bc0dab
python3 examples/middleware-foundation/acceptance.py --durable-result
```

Build the three images from committed sources with BuildKit SSH forwarding
(`--ssh default` or `--ssh default=<key>`); the output records each image's
`org.opencontainers.image.revision`. managed-nosql-store as the store,
browser rendering and AWS are not covered by this mode.
