# Container deployment audit

2026-09-20 UTC (September 19 in America/New_York). Requested by the operator
while adopting this middleware stack in aws-agentcore. The scope is the shared
backend/container system, not another frontend implementation.

## Verified durable foundation follow-up

[Middleware foundation](../../examples/middleware-foundation/README.md) now
provides an isolated Compose profile and a repeatable container acceptance gate.
It clean-builds MNS from lockfile dependencies, starts its existing single-voter
Raft mode, and runs MQ with DDB storage. Verified: publish survives SIGKILL and
replacement; a pre-restart receipt deletes the recovered body; acknowledged
deletion survives replacement; store outage rejects acknowledgement and the
same receipt succeeds after recovery. The gate records actual image IDs.

The default standalone MNS mode remains volatile. This closes the ordinary
queue body/acknowledgement floor, not the full persistence or deployment scope.
Restart visibility preservation, delays/dedup/groups, multi-owner fencing,
application table initialization, auth/readiness and CDK remain open.

## Changes in the initial pass

- Both Compose files now use the gateway image's `node server.js` default. The
  old override `node src/server.js` pointed to a file absent from the image.
  The source mounts were also misleading: this image runs compiled output.
  Rebuild on source changes; use Tilt for its documented development workflow.
- Builds that fetch private Git dependencies forward the SSH agent. LVS uses
  its Dockerfile's separate `gh-token` build secret, supplied via `GH_TOKEN`.
  No build credential is embedded in the Compose file.
- Event-catalog now calls MQ at `http://message-queue:3002`, and waits for MQ
  health. MQ schema lookup calls `http://event-catalog:3010`.
- MNS gets writable data/backup directories. Its probe uses the supported
  DynamoDB `ListTables` API; neither `GET /` nor `GET /health` is implemented.
- MQ's existing memory mode is explicit, pending a verified durable deployment.

Validated with Docker Compose config for the local stack and all legacy
profiles. An isolated existing gateway image confirmed `/app/server.js` exists
and `/app/src/server.js` does not. This is not full-stack acceptance.

## Current service map

| Component | Runs separately? | Role |
| --- | --- | --- |
| realtime-examples | Yes | Gateway consuming realtime-modules/DC; adapters and auth wiring |
| platform-api | Yes | REST/domain operations, outbox, pipeline execution/bootstrap |
| message-queue | Yes | Durable delivery when its DDB store is explicitly selected |
| event-catalog | Yes, inventory/observability service | Library fast path remains local to publishers |
| Redis | Yes | Signals, fanout, shared realtime state |
| DynamoDB-compatible store | Yes locally; managed service on AWS is an option | Application and MQ persistence |
| live-video-streaming | Feature-dependent service | SFU/media; needs separate network/storage validation |
| transcription worker | Feature-dependent process/container | Consumes MQ jobs; current Tilt also supports a host process |
| distributed-core, realtime-modules, service-runtime, pipeline-runtime | Libraries | Do not add independent containers for these packages |

The constitution's old description of event-catalog as library-only is stale;
the owning repo currently implements the registry service. Follow executable
entrypoints and package pins rather than older milestone prose.

## Remaining acceptance gaps

1. **Persistence:** `MESSAGE_QUEUE_STORE=ddb` selects the existing five DDB
   adapters. Merely setting `DYNAMODB_ENDPOINT` does not. The MNS default
   standalone item store is volatile: an isolated container wrote/read an item,
   restarted, and lost it. The corrected image preserves its schema under
   `DATA_DIR`, but that still does not persist the item. A named volume alone
   does not select a durable item-store mode. Verify the chosen MNS durable
   mode or use AWS DynamoDB; don't claim either has been accepted by this audit.
2. **Initialization:** local Compose lacks application table/GSI provisioning.
   Tilt's setup script has broader definitions than the small adopter stack.
   Its blanket `|| true` also masks real initialization failures. Consolidate
   schemas and add a bounded, idempotent initialization job that fails on real
   errors; gate app startup on its successful completion.
3. **Build reproducibility:** gateway and platform-api still resolve dependencies
   without committed lockfile enforcement inside their Docker builds. MNS now installs Linux dependencies from its lockfile; the earlier
   host `node_modules` copy is fixed. Pin image digests and package commits, install
   Linux dependencies in a build stage, and verify the actual runtime imports.
4. **Production configuration:** local auth bypasses and fixed host ports are
   development settings. Production needs identity verification, service auth,
   queue ACL/bootstrap persistence, private networking and managed secrets.
   MQ `AUTH_ENABLED=true` alone does not deny queues lacking an ACL today.
5. **Health:** MQ `/health` and `/ready` return unconditional success. Deep
   dependency readiness, startup failure and drain behavior need explicit tests.
6. **LVS:** Compose now forwards its declared build secret, but this audit did
   not cold-build or validate RTC, UDP ports, recordings, or transcription.
7. **CDK:** existing stacks do not yet provide this entire topology. Shared
   infrastructure is concretely tied to the demo stack; snapshot table import
   assumes `crdt-snapshots` already exists. The gateway task lacks several
   backing-service URLs/secrets/table grants required by newer functionality.
   Its default image is `latest`; WSS output can be misleading when no ACM
   certificate is provided. Do not equate a successful synth with deployability.

## Next implementation sequence

1. A versioned service/config/storage inventory used by Compose and CDK, with
   development and production requirements separately validated.
2. Reproducible image builds and a fresh-project bootstrap, including table/GSIs.
3. MQ publish/receive/ack and document save tests across process and container
   replacement; unavailable-store tests must not return a false durable success.
4. Reusable CDK wiring accepting existing VPC/cluster/auth resources, image
   digests, secrets, and stores. No cloud apply in this research pass.
5. Authenticated end-to-end application integration after the backend passes.

Docker's startup dependencies distinguish process start, health, and a completed
initialization job; use the appropriate condition for each edge:
[Compose startup order](https://docs.docker.com/compose/how-tos/startup-order/).
ECS only evaluates container health checks declared in its task definition, so
carry the tested probes into CDK explicitly:
[ECS health checks](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/healthcheck.html).
