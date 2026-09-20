> **Current handoff (2026-09-20):** [Active Now revised-design checkpoint](design/active-now/README.md). Read it first; the status and percentages below are historical and refer to the earlier scope.

# Active now — resume checkpoint, 2026-09-19

Estimated full-feature completion: about 65%, an engineering estimate rather than a test-pass percentage. The feature is not complete or deployed.

## Execution stopped

Integration session `01a0bb8e-29d2-7050-b383-216eaccde86c` exited 1 with **Selected model is at capacity. Please try a different model.** This was not a reported quota-exhaustion error. The automatic audit follow-up did not start because its prerequisite run failed. No integration coordinator is currently running.

Execution files:
- `/Users/dev/.codex/task-runs/active-now-20260919-integration/`
- `/Users/dev/.codex/task-runs/active-now-20260919-audit-integration/`

Resume from the normal local main checkouts. Preserve uncommitted runtime integration in realtime-examples and platform-api. Do not discard it or rebuild the source tickets. The main handoff's older inventories are historical; this checkpoint and the final implementation-log entries supersede them.

## Tested audit fixes are now integrated

Do NOT cherry-pick the original audit branches again:

| Repository | Original audit commit | Applied on local main |
| --- | --- | --- |
| realtime-modules | abbbde1 | c75d2c8 |
| realtime-modules | 5d69c74195b1a9a0c1ec2bcb15b99cbed4ee3e77 | 103c373 |
| realtime-examples | 237791de000868cc41a32386aa3843ffd24ab943 | d2c0bf58 |

Realtime library build output is committed at `3a31faa`. Fixes cover source-scoped event dedup, node/edge ordering, deletion of only the correct resources, collision-resistant org/actor-bound resource IDs, stable viewer/query/policy placeholder IDs, and revocation races during capability open/use.

Validation rerun on current main:
- realtime-modules: 10 suites / 80 tests passed; full build and verification of 29 exported subpaths passed.
- Gateway: 4 work-graph suites / 39 tests passed; production TypeScript build passed.
- Nine added capability race/error cases failed against the original implementation and pass with the fix.

A legacy nested `realtime-examples/src/node_modules/@connorhoehn/realtime-modules` shadowed the root package and broke runtime server imports. It was moved intact to the integration run directory as `legacy-nested-realtime-modules`; source resolution now reaches the intended root package. No shared service was restarted.

The root consumer package still predates the latest projection/identity fixes. Repack the library at `3a31faa` (or later), install the final artifacts in every consumer, and verify bytes before final acceptance. Producer IDs changed before first rollout; rebuild isolated experimental rows rather than mixing old and new IDs. No production migration is authorized. No remote pushes or deployments were performed during this checkpoint.

## Latest integration evidence

The implementation log records authenticated platform routes and service lifecycle, durable ingestion/outbox, shared signed cursors, gateway registration/replay, and concrete source-policy composition. The coordinator recorded 61 focused platform tests and a real DynamoDB integration test passing. The isolated database uses localhost:18000 with the `active_now_` prefix; do not restart shared Tilt services.

These are backend milestones, not end-to-end acceptance. Frontend adapters/components are on main; actual MessagesPage/full-view/composer wiring remains incomplete. Several runtime integration files in app and platform-api are still uncommitted.

## Required continuation

1. Finish authoritative transition hooks for all six sources, including both AWS compute emitters, and verify durable identity attribution and explicit provenance/session projection. Baseline mappers accepted producedByRunId, artifactIds, and explicitRelatedResource but projection did not consume them.
2. Finish C2: actual Active now entry, sharing controls and preview, split/full graph with preserved draft/selection/viewport, explicit composer send, recipient-specific node/edge reference resolution, and source-approved collaboration actions.
3. Fix remaining audited privacy/persistence gaps in composed paths: strongly consistent grant authorization (GSI only discovers keys), revision-fenced paginated projection reads, erasure enumeration under lock, IANA day queries spanning UTC partitions, and an explicit live-day boundary so live-only sharing cannot disclose arbitrary historical dates.
4. Platform policy.ts duplicates filtering and sequential placeholder IDs. Reuse the corrected shared filter or eliminate the divergence; the library fix alone does not fix that HTTP path.
5. Wire capability open(signal) cancellation into actual source attachment, then prove already-open observe/control sessions close on revoke and reject delayed approvals. Library guard tests alone are insufficient.
6. Run real two-identity HTTP/WS adversarial and browser checks: hidden endpoint/edge, membership changes, pause/stop/expiry, source outage, cursor replay/gaps, snapshot-subscribe race, mixed-permission recipients, and read-to-control rejection. Repack/install exact final producer artifacts and finish builds before any completion claim.

Detailed parent audit and reproductions: `/Users/dev/.codex/task-runs/active-now-20260919-integration/parent-audit.md`. Its original cherry-pick instructions are superseded by the applied-commit mapping above. Keep the feature flag off until acceptance; all original product scope remains in force.
