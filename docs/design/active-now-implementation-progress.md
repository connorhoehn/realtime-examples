# Active Now implementation ledger

Updated 2026-09-20. Full scope remains [the vertical plan](active-now-vertical-plan.md). Current resume entry is [the committed handoff](active-now/README.md), with archived original spec, both prototypes, screenshots, agent confirmations, procedures and detailed next steps.

Full revised-feature completion estimate: **about 25%**. This is an engineering estimate, not a test-pass metric. The new shared renderer is released but **not yet supplied `activity` by the real Social host**. End-to-end completion is not claimed.

## Committed checkpoint

| Repo | Commit | Work |
| --- | --- | --- |
| platform-api | `e7f6505` | Outbox continuation across filtered pages, retry retention, in-flight coalescing |
| platform-api | `fc01b86` | Effective source-authorization digest in snapshots/cursors |
| ui-components | `b3310c6a` | Controlled effort graph, compact nodes, time window, revision inspector and fixture |
| ui-components | `3f637ce6` | Controlled rich drafts and asynchronous send acceptance |
| ui-components | `b46166df` / 2.332.0 | Integrated release with tracked build artifacts, pushed and installed in app |
| realtime-modules | `5b6938e` / 0.70.0 | Opt-in v2 contracts, strict validation and reference codec; pushed, not adopted by consumers |
| realtime-examples | `87f402f4` | Identity/conversation-scoped drafts/files/replies/references, upload departure protection and UI pin |

Concurrent document-library and app changes were preserved. The app continues using realtime-modules `99eb8c3` / 0.69.4; new v2 producers/resolvers/history are not enabled.

## Verification

- UI integrated release: **792 files, 8,521 passed, 2 skipped**; lint and build passed.
- Shared library: **114 suites, 1,392 tests passed**; build/export verification and typecheck passed. Work graph subset: 9 suites / 85 tests.
- App: **16 files, 74 tests passed**; `tsc -b` and production build passed.
- Platform fixes: **31 targeted tests passed**; production build passed. Full typecheck has existing failures outside this change; not a fully green baseline.
- Installed UI: all **260 dist files matched** the released producer bytes.
- Component browser matrix: 24 width/mode/effort-count cases, no page exceptions or measured label/card intersections; split fixture has fixed ~895px pane, not the full real-app matrix.
- Final local app smoke: connected at 1440×900, real composer rendered, zero page exceptions, no one sharing work at that moment. No messages sent. New graph integration not verified because it is not wired.
- API health HTTP 200 with DynamoDB/Redis healthy; frontend HTTP 200. Tilt frontend restarted on port 11350 and Ready/UpToDate with runtimeStatus ok.

## Package status

| Package | Status |
| --- | --- |
| P00 baseline/capability inventory | Partial; live two-account revoke and artifact/Ask/compute inventory remain |
| P01 v2 contracts | Partial reader checkpoint; negotiation, source identities/events and composite replay remain |
| P02 shared UI | Substantial source implementation; narrow split inspector, routing/cycle layout, full browser/e2e/a11y gates remain |
| P03 app host | Draft/reference/identity foundations; actual activity prop, destination and view/URL/scroll continuity remain |
| P04 provenance/producers | Revised design not implemented |
| P05 history/persistence | Outbox fix complete; real history/checkpoints/composite cursors remain |
| P06 authorization | Source digest fix complete; live proof and v2 detail/count/action filtering remain |
| P07 artifacts | Real presentation revisions/previews remain |
| P08 live transport | Authoritative freshness, event-driven replay and discovery remain |
| P09 references/feedback | Codec and draft foundations; recipient resolution/anchors/counts/chat jumps remain |
| P10 compute | Real session identity, durable recovery and output observation remain |
| P11 transcript | Real authorized Ask and validated citations remain |
| P12 integration/release | Package/byte/runtime checkpoint verified; full real-source/ACL/browser/migration acceptance remains |

The handoff lists known host command-send and full-route selection/destination gaps. Do not interpret passing unit tests as evidence those unimplemented flows are complete. Work is checkpointed for the user to resume later; the broader goal is unfinished.

## 2026-09-21

See `docs/design/active-now/README.md` "Checkpoint 2026-09-21": both prototype targets render in the real app; pins ui-components 2.337.0, realtime-modules 0.76.0; evidence under `docs/design/active-now/evidence/*2026-09-21*`.
