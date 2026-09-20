# Consume the document middleware

The grant-enabled local profile extends the existing foundation:

```sh
docker compose -p document-workspace --profile application \
  -f examples/middleware-foundation/compose.yml \
  -f examples/middleware-foundation/compose.document-grants.yml config --quiet
```

Supply the required image and credential variables through your existing secret
workflow. This command validates configuration only; it does not start or change
services. Images must be built from the pinned source revisions and referenced by
immutable digest. The profile publishes no host ports. The BFF issuer/epoch URL
must be reachable from the containers. The signing private key stays in the BFF.

This profile removes dev identity bypasses, enables document grant validation,
and gives filesystem uploads a named volume. The shared schema now provisions
`file-uploads`; its expired *unfinished* rows may be collected, while completed
assets retain metadata. Use a fresh isolated project name for acceptance; do not
restart another project's shared Docker stack.

## AWS CDK package export

Import the existing deployment composition using the repo's exact git SHA:

```ts
import {
  ApplicationTables, DocumentWorkspaceServices,
} from 'realtime-examples/cdk/document-workspace';
```

The tracked `dist-cdk` output is built with `npm run build:cdk:package`. The
construct consumes an existing VPC, ECS cluster, private DNS namespace,
`ApplicationTables`, dedicated MQ table, private Redis host/security group and
EFS upload access point/security group. It creates four private Fargate services:
gateway, platform-api, event-catalog and MQ, each with one task, immutable ECR
image digest, explicit architecture and stop-before-start deployments. It reuses
`MessageQueueTask` and the canonical table manifest. It does not copy schemas,
create a second VPC/identity provider/cache, auto-scale document writers, or apply
a cloud deployment.

The complete typed props are exported from
`lib/document-workspace-services.ts`. Required secrets are separate references:
MQ receiver auth, catalog auth, gateway receiver auth, BFF epoch policy credential,
Ed25519 public key, and the platform's existing video startup credentials. Task
roles receive table-scoped access from the caller's explicit feature table lists;
no wildcard DynamoDB grant or CreateTable permission is introduced. Runtime TTL
bootstrap may read TTL state; the schema construct already configures TTL.

Caller responsibilities:

- Provision Redis using the existing `RedisService` or an established cache and
  pass its private host/port/security group. Current gateway code still builds a
  plain `redis://host:port` URL; this contract does not claim authenticated/TLS
  Redis support. Network access is private and limited to service security groups.
- Provide a persistent EFS access point with a writable POSIX identity for the
  container. Upload transport uses the existing filesystem adapter. EFS transit
  encryption and access-point-scoped IAM mount/write are enabled. This is not an
  S3 adapter, so adding S3 IAM or bucket CORS alone would not persist an upload.
- Grant the gateway/platform network access to the BFF session epoch endpoint;
  the BFF checks its machine credential and authoritative session epoch.
- Attach gateway target port 8080 to an HTTPS ALB listener for WebSocket upgrade
  and protected upload routes. Configure idle timeout for real-time sessions.
  Use HTTP health/readiness, not a WebSocket health check. Add SG ingress from
  the ALB only. Keep platform port 3001 private behind the BFF unless an explicit
  authenticated public API route is desired.
- Ensure gateway shutdown drains/flushes its durable document updates. The ECS
  stop grace is 120 seconds; do not enable overlapping writers without proving
  ownership fencing and forwarding.

CDK synthesis verifies resource contracts, not cloud service readiness. No AWS
apply is performed by these tests. Actual two-user reconnect/cold-restart and
credential-revocation acceptance must use the integrated immutable images.
