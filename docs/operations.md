# Operations

## Health check

```bash
./scripts/cross-repo-health.sh
```

Run periodically (or before/after a multi-repo session) to catch:

- **Pin drift** between siblings — the #1 source of session-end surprises
- **Uncommitted dist/ files** — silent ship gap (build output not checked in)
- **Unpushed commits** — work stranded locally
- **Latest tag per repo** — at-a-glance library version state

### Filtered views

```bash
./scripts/cross-repo-health.sh --pin-only         # pin drift section only
./scripts/cross-repo-health.sh --uncommitted-only  # repo summary (uncommitted/unpushed) only
```

### Interpreting pin drift output

Pins are compared by SHA. A `⚠ DRIFT` line means the consumer's pinned commit does not
match the SHA of the library's latest tag. Common causes:

- Library shipped a new tag after the consumer's last pin reconcile
- Consumer pins by tag name (not SHA) — update to SHA-style pin to make drift detectable

### Repos covered

The 11 platform repos: `websocket-gateway`, `distributed-core`, `event-catalog`,
`platform-api`, `dc-k8s-operator`, `realtime-modules`, `ui-components`,
`service-runtime`, `message-queue`, `managed-nosql-store`, `aws-agentcore`.
