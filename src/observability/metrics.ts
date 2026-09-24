// src/observability/metrics.ts
//
// Shadow Prometheus metrics layer. Coexists with the legacy
// CloudWatch-pushing MetricsCollector at src/utils/metrics-collector.js;
// the legacy collector is the source of truth for production dashboards
// today. This module exposes the same observations through
// distributed-core's MetricsRegistry so a Prometheus scrape at
// `GET /internal/metrics` can pick them up.
//
// Cutover from CloudWatch push → Prometheus pull is a separate phase
// (see .planning/DISTRIBUTED-CORE-INTEGRATION-SPEC.md, Track 2). Until
// then this is additive and side-effect-free with respect to existing
// CloudWatch dashboards.

import * as os from 'os';
import { MetricsRegistry, formatPrometheus } from 'distributed-core';

const SERVICE = process.env.WSG_SERVICE_NAME || 'gateway';
const NODE_ID = process.env.WSG_NODE_ID || os.hostname();

// Cell-architecture Phase 1 — CELL_ID is set by the helm chart only when
// `cell.cellId` is configured (per-cell overlay; see
// .agent/CELL-ARCHITECTURE-DESIGN-2026-06-13.md and
// k8s/helm/.../templates/configmap.yaml). When present, it is attached as a
// CONSTANT `cell` label on EVERY gateway metric — exactly like `node_id` /
// `service` above — so a multi-cell Prometheus scrape can slice the fleet per
// cell. When CELL_ID is empty/unset (single-cell deploys, today's default) the
// label is OMITTED entirely so the metric output stays byte-identical to the
// pre-cell shape. Read once at module init, mirroring NODE_ID.
const CELL_ID = (process.env.CELL_ID || '').trim();
const BASE_LABELS: Record<string, string> = CELL_ID
    ? { service: SERVICE, node_id: NODE_ID, cell: CELL_ID }
    : { service: SERVICE, node_id: NODE_ID };

const registry = new MetricsRegistry(NODE_ID);

// Pre-register the shadowed metrics so the snapshot is non-empty even
// before any traffic arrives (Prometheus scrapes prefer presence to
// gaps). One Counter/Gauge per (name, labels) tuple — labels are baked
// at creation time in distributed-core's MetricsRegistry.
const activeConnections = registry.gauge('wsg_active_connections', BASE_LABELS, 'Currently open WebSocket connections.');
const messagesTotal = registry.counter('wsg_messages_total', BASE_LABELS, 'Total inbound WebSocket messages processed.');
const reconnectAttemptsTotal = registry.counter('wsg_reconnect_attempts_total', BASE_LABELS, 'Reconnection attempts received from clients with a sessionToken.');
const reconnectSuccessesTotal = registry.counter('wsg_reconnect_successes_total', BASE_LABELS, 'Reconnection attempts that successfully restored the previous session.');
const reconnectFailuresTotal = registry.counter('wsg_reconnect_failures_total', BASE_LABELS, 'Reconnection attempts that failed (token expired, restore error, etc).');
const connectionFailuresTotal = registry.counter('wsg_connection_failures_total', BASE_LABELS, 'WebSocket connection attempts rejected before/at handshake.');

// B3 (admission hardening) — connection-admission rejection counter. Counts
// HTTP→WS upgrade attempts refused BEFORE authentication by the admission
// layer in server.ts. Distinct from wsg_connection_failures_total, which
// covers auth-time failures; this counter covers capacity refusals only.
// Bounded cardinality:
//   reason ∈ { 'total_limit', 'ip_limit', 'admission_gate' }
//   - total_limit    : MAX_TOTAL_CONNECTIONS reached (503 + Retry-After)
//   - ip_limit       : MAX_CONNECTIONS_PER_IP reached (429 + Retry-After)
//   - admission_gate : WS_MAX_CONCURRENT_HANDSHAKES in-flight handshake gate
//                      saturated (503 + Retry-After)
// Pre-registered so a Prometheus scrape always sees all three time-series
// even before any refusal occurs.
const ALLOWED_CONNECTION_REJECTION_REASONS: readonly string[] = Object.freeze([
    'total_limit', 'ip_limit', 'admission_gate',
]);
const connectionRejectionCounters = new Map<string, any>();
for (const reason of ALLOWED_CONNECTION_REJECTION_REASONS) {
    connectionRejectionCounters.set(
        reason,
        registry.counter(
            'wsg_connection_rejections_total',
            { ...BASE_LABELS, reason },
            'WebSocket upgrade attempts refused by the admission layer before auth (per reason).',
        ),
    );
}

function recordConnectionRejection(reason: string): void {
    if (!ALLOWED_CONNECTION_REJECTION_REASONS.includes(reason)) return;
    const counter = connectionRejectionCounters.get(reason);
    if (counter) counter.inc();
}

// hub#1491 — contract-aware service rejection counter. Counts inbound WS
// frames refused by the MessageValidator service whitelist, split by why:
//   reason ∈ { 'not_enabled', 'unknown' }
//   - not_enabled : service is declared in the client contract (event-catalog
//                   bundles / realtime-modules hooks: fileupload,
//                   videohangout, subscribe) but has no implementation on
//                   this gateway → SERVICE_NOT_ENABLED error frame.
//   - unknown     : service is not in the contract at all (typo, stale
//                   client, probe) → UNKNOWN_SERVICE error frame.
// Pre-registered so a Prometheus scrape always sees both time-series.
const ALLOWED_SERVICE_REJECTION_REASONS: readonly string[] = Object.freeze([
    'not_enabled', 'unknown',
]);
const serviceRejectionCounters = new Map<string, any>();
for (const reason of ALLOWED_SERVICE_REJECTION_REASONS) {
    serviceRejectionCounters.set(
        reason,
        registry.counter(
            'wsg_service_rejections_total',
            { ...BASE_LABELS, reason },
            'Inbound WS frames rejected by the service whitelist, by rejection class (per reason).',
        ),
    );
}

function recordServiceRejection(reason: string): void {
    if (!ALLOWED_SERVICE_REJECTION_REASONS.includes(reason)) return;
    const counter = serviceRejectionCounters.get(reason);
    if (counter) counter.inc();
}

// EKS finding #8 — pre-session inbound frame accounting. On a real network
// the WS `open` event races ahead of the gateway's session bootstrap
// (resolveReconnection → createSession → service onClientConnect), and
// frames sent in that window used to be dropped silently — scenario A on
// sfu-dev delivered 0/14,846 frames until the swarm client waited for
// {type:'session'}. Frames are now queued per-connection (bounded) and
// replayed in order once the session frame is sent. Bounded cardinality:
//   outcome ∈ { 'queued', 'replayed', 'dropped' }
//   - queued   : frame arrived before session bootstrap finished; buffered.
//   - replayed : buffered frame dispatched in order after {type:'session'}.
//   - dropped  : queue bound exceeded, or the connection died before the
//                session was established (buffered frames abandoned).
// Pre-registered so a Prometheus scrape always sees all three time-series.
const ALLOWED_PRE_SESSION_FRAME_OUTCOMES: readonly string[] = Object.freeze([
    'queued', 'replayed', 'dropped',
]);
const preSessionFrameCounters = new Map<string, any>();
for (const outcome of ALLOWED_PRE_SESSION_FRAME_OUTCOMES) {
    preSessionFrameCounters.set(
        outcome,
        registry.counter(
            'wsg_pre_session_frames_total',
            { ...BASE_LABELS, outcome },
            'Inbound WS frames that arrived before session bootstrap completed (per outcome).',
        ),
    );
}

function recordPreSessionFrame(outcome: string): void {
    if (!ALLOWED_PRE_SESSION_FRAME_OUTCOMES.includes(outcome)) return;
    const counter = preSessionFrameCounters.get(outcome);
    if (counter) counter.inc();
}

// Pipeline lifecycle counters. Pre-registered so a scrape sees zero before traffic;
// call-site wiring lands in Wave 2.
const pipelineTriggersTotal = registry.counter('pipeline_triggers_total', BASE_LABELS, 'Pipeline runs created via trigger or webhook.');
const pipelineApprovalsTotal = registry.counter('pipeline_approvals_total', BASE_LABELS, 'Pipeline approval decisions resolved (approved or rejected).');
const pipelineCancelsTotal = registry.counter('pipeline_cancels_total', BASE_LABELS, 'Pipeline runs explicitly cancelled by an operator.');
const pipelineErrorsTotal = registry.counter('pipeline_errors_total', BASE_LABELS, 'Pipeline operations that failed (bridge throw, probe timeout, etc).');

// Owner-aware routing (Wave 4c step 2 / DC-PIPELINE-7). Counts message-router
// `sendToChannel` invocations that resolved to a non-local room owner and
// attempted peer-addressed delivery via distributed-core's PeerMessaging.
// Outcomes:
//   - ok: peer-send resolved successfully.
//   - peer_failed_fallback: peer-send threw; we fell back to Redis fan-out
//     so the message is NOT dropped.
const peerRoutedOk = registry.counter(
    'gateway_message_peer_routed_count',
    { ...BASE_LABELS, outcome: 'ok' },
    'Owner-aware peer-addressed deliveries from message-router (per-outcome).',
);
const peerRoutedFailed = registry.counter(
    'gateway_message_peer_routed_count',
    { ...BASE_LABELS, outcome: 'peer_failed_fallback' },
    'Owner-aware peer-addressed deliveries from message-router (per-outcome).',
);

// Call signaling action counters. Bounded cardinality:
//   action       ∈ ALLOWED_CALL_ACTIONS  (CallService whitelist)
//   target_kind  ∈ { 'targeted', 'broadcast' }
// Pre-registered so a Prometheus scrape always sees the time-series even
// before any call traffic, and so we never lazily create metrics with
// label values pulled from the wire.
const ALLOWED_CALL_ACTIONS: readonly string[] = Object.freeze(['invite', 'accepted', 'declined', 'cancelled', 'ended']);
const ALLOWED_CALL_TARGET_KINDS: readonly string[] = Object.freeze(['targeted', 'broadcast']);
const callActionCounters = new Map<string, any>();
for (const action of ALLOWED_CALL_ACTIONS) {
    for (const targetKind of ALLOWED_CALL_TARGET_KINDS) {
        const key = `${action}|${targetKind}`;
        callActionCounters.set(
            key,
            registry.counter(
                'wsg_call_actions_total',
                { ...BASE_LABELS, action, target_kind: targetKind },
                'Call signaling actions handled by CallService (per action and target kind).',
            ),
        );
    }
}

function recordCallAction(action: string, targetKind: string): void {
    if (!ALLOWED_CALL_ACTIONS.includes(action)) return;
    if (!ALLOWED_CALL_TARGET_KINDS.includes(targetKind)) return;
    const counter = callActionCounters.get(`${action}|${targetKind}`);
    if (counter) counter.inc();
}

// WS disconnect taxonomy. Bounded `code_class` cardinality so an attacker
// can't blow up the time-series by spraying arbitrary close codes:
//   - 'normal'   : 1000, 1001 (graceful client/server-initiated close)
//   - 'abnormal' : 1006 (no close frame received — TCP-level drop, ping timeout)
//   - 'app'      : 4xxx (application-defined close codes)
//   - 'protocol' : other 1xxx (1002 protocol error, 1011 server error, etc.)
//   - 'unknown'  : everything else (incl. missing code)
// Pre-registered so a Prometheus scrape always sees the time-series even
// before any disconnects occur.
const ALLOWED_DISCONNECT_CODE_CLASSES: readonly string[] = Object.freeze(['normal', 'abnormal', 'app', 'protocol', 'unknown']);
const disconnectCounters = new Map<string, any>();
for (const codeClass of ALLOWED_DISCONNECT_CODE_CLASSES) {
    disconnectCounters.set(
        codeClass,
        registry.counter(
            'wsg_disconnect_total',
            { ...BASE_LABELS, code_class: codeClass },
            'WebSocket close events bucketed by close-code taxonomy.',
        ),
    );
}

function classifyCloseCode(code: any): string {
    if (code === 1000 || code === 1001) return 'normal';
    if (code === 1006) return 'abnormal';
    if (typeof code !== 'number' || !Number.isFinite(code)) return 'unknown';
    if (code >= 4000 && code <= 4999) return 'app';
    if (code >= 1000 && code <= 1999) return 'protocol';
    return 'unknown';
}

function recordDisconnect(code: any): void {
    const codeClass = classifyCloseCode(code);
    const counter = disconnectCounters.get(codeClass);
    if (counter) counter.inc();
}

// Writeback dispatcher outcome counters (R3 wave 3 #8). Mirrors the
// `_stats` shape exposed by /internal/stats so operators can answer
// "is writeback healthy?" from a Prometheus scrape. Bounded cardinality
// — outcomes are baked at registration. Each `_stats` increment in the
// dispatcher also calls recordWritebackOutcome().
const ALLOWED_WRITEBACK_OUTCOMES: readonly string[] = Object.freeze(['acked', 'conflict', 'error', 'ignored']);
const writebackCounters = new Map<string, any>();
for (const outcome of ALLOWED_WRITEBACK_OUTCOMES) {
    writebackCounters.set(
        outcome,
        registry.counter(
            'wsg_writeback_total',
            { ...BASE_LABELS, outcome },
            'Writeback dispatcher outcomes (per-outcome).',
        ),
    );
}

function recordWritebackOutcome(outcome: string): void {
    if (!ALLOWED_WRITEBACK_OUTCOMES.includes(outcome)) return;
    const counter = writebackCounters.get(outcome);
    if (counter) counter.inc();
}

// CRDT snapshot outcome counters (R3 wave 3 #3). Bounded cardinality:
//   outcome ∈ { 'ok', 'error' }
//   source  ∈ { 'redis', 'ddb', 'empty' }  -- hydration source path
// The dimension is dual-purpose: snapshot writes use source='ddb'
// (eventbridge → ddb terminal store) since that's the durable target;
// hydration uses 'redis' / 'ddb' / 'empty' depending on which path won.
const ALLOWED_SNAPSHOT_OUTCOMES: readonly string[] = Object.freeze(['ok', 'error']);
const ALLOWED_SNAPSHOT_SOURCES: readonly string[] = Object.freeze(['redis', 'ddb', 'empty']);
const snapshotCounters = new Map<string, any>();
for (const outcome of ALLOWED_SNAPSHOT_OUTCOMES) {
    for (const source of ALLOWED_SNAPSHOT_SOURCES) {
        const key = `${outcome}|${source}`;
        snapshotCounters.set(
            key,
            registry.counter(
                'wsg_crdt_snapshot_total',
                { ...BASE_LABELS, outcome, source },
                'CRDT snapshot write/hydrate outcomes (per outcome and source).',
            ),
        );
    }
}

function recordCrdtSnapshot(outcome: string, source: string): void {
    if (!ALLOWED_SNAPSHOT_OUTCOMES.includes(outcome)) return;
    if (!ALLOWED_SNAPSHOT_SOURCES.includes(source)) return;
    const counter = snapshotCounters.get(`${outcome}|${source}`);
    if (counter) counter.inc();
}

// PR-W2.2 — CRDT snapshot ownership gate. Counts snapshot writes that the
// gateway-side OwnershipGatedSnapshotStore short-circuited because the
// local node is not the owner of the channel under multi-node deployment.
// Bounded cardinality:
//   reason ∈ { 'not_owner' }
// The only legitimate skip reason today is "this replica does not own the
// room"; if/when we add more (e.g. circuit-broken DDB), extend the allow-
// list here. The realtime-modules SnapshotManager calls putSnapshot once
// per channel per interval, so on an N-node cluster with one owner this
// counter ticks (N-1) times per interval per active channel.
const ALLOWED_SNAPSHOT_SKIP_REASONS: readonly string[] = Object.freeze(['not_owner']);
const snapshotSkipCounters = new Map<string, any>();
for (const reason of ALLOWED_SNAPSHOT_SKIP_REASONS) {
    snapshotSkipCounters.set(
        reason,
        registry.counter(
            'crdt_snapshot_writes_skipped_total',
            { ...BASE_LABELS, reason },
            'CRDT snapshot writes short-circuited by the gateway-side ownership gate (per reason).',
        ),
    );
}

function recordCrdtSnapshotSkipped(reason: string): void {
    if (!ALLOWED_SNAPSHOT_SKIP_REASONS.includes(reason)) return;
    const counter = snapshotSkipCounters.get(reason);
    if (counter) counter.inc();
}

// PR-W2.9 — ChatStore ownership gate. Counts chat-message persistence
// writes that the gateway-side OwnershipGatedChatStore short-circuited
// because the local node is not the owner of the channel under multi-
// node deployment. Bounded cardinality: reason ∈ { 'not_owner' }.
// On an N-node cluster with one owner per chat room, every non-owner
// receiving a `chat send` for that room ticks this counter once.
const ALLOWED_CHAT_WRITE_SKIP_REASONS: readonly string[] = Object.freeze(['not_owner']);
const chatWriteSkipCounters = new Map<string, any>();
for (const reason of ALLOWED_CHAT_WRITE_SKIP_REASONS) {
    chatWriteSkipCounters.set(
        reason,
        registry.counter(
            'chat_writes_skipped_total',
            { ...BASE_LABELS, reason },
            'ChatStore writes short-circuited by the gateway-side ownership gate (per reason).',
        ),
    );
}

// NFR #14 — where a replica found the run a terminal pipeline event named:
// its own trigger ('local'), the shared cache-Redis ledger ('shared'), or
// nowhere ('none': a run no gateway triggered, e.g. a REST or scheduled run).
const ALLOWED_RUN_LEDGER_RESOLUTIONS: readonly string[] = Object.freeze(['local', 'shared', 'none']);
const runLedgerCounters = new Map<string, any>();
for (const result of ALLOWED_RUN_LEDGER_RESOLUTIONS) {
    runLedgerCounters.set(
        result,
        registry.counter(
            'workgraph_run_ledger_resolutions_total',
            { ...BASE_LABELS, result },
            'Terminal pipeline run events and where this replica found the run in the work-graph run ledger.',
        ),
    );
}

function recordRunLedgerResolution(result: string): void {
    runLedgerCounters.get(result)?.inc();
}

function recordChatWriteSkipped(reason: string): void {
    if (!ALLOWED_CHAT_WRITE_SKIP_REASONS.includes(reason)) return;
    const counter = chatWriteSkipCounters.get(reason);
    if (counter) counter.inc();
}

// PR-W2.10 — CRDT hot-cache ownership gate. Counts Redis hot-cache
// snapshot writes that the gateway-side OwnershipGatedHotCache short-
// circuited because the local node is not the owner of the channel.
// Bounded cardinality: reason ∈ { 'not_owner' }. The library writes
// to hot cache after every CRDT update; on an N-node cluster with one
// owner per doc this ticks (N-1) times per update for the affected doc.
const ALLOWED_HOTCACHE_SKIP_REASONS: readonly string[] = Object.freeze(['not_owner']);
const hotCacheSkipCounters = new Map<string, any>();
for (const reason of ALLOWED_HOTCACHE_SKIP_REASONS) {
    hotCacheSkipCounters.set(
        reason,
        registry.counter(
            'crdt_hotcache_writes_skipped_total',
            { ...BASE_LABELS, reason },
            'CRDT hot-cache writes short-circuited by the gateway-side ownership gate (per reason).',
        ),
    );
}

function recordCrdtHotCacheSkipped(reason: string): void {
    if (!ALLOWED_HOTCACHE_SKIP_REASONS.includes(reason)) return;
    const counter = hotCacheSkipCounters.get(reason);
    if (counter) counter.inc();
}

// Presence shadow-write counters (R3 quick win #4). Bounded cardinality:
//   op      ∈ { 'write', 'release' }
//   outcome ∈ { 'ok', 'fail' }
// = 4 time-series. Lets operators observe shadow-write divergence rate
// before flipping authoritative-reads on the registry, replacing the
// blind `.warn` log on the `_shadowWritePresence` / `_shadowReleasePresence`
// failure path.
const ALLOWED_PRESENCE_SHADOW_OPS: readonly string[] = Object.freeze(['write', 'release']);
const ALLOWED_PRESENCE_SHADOW_OUTCOMES: readonly string[] = Object.freeze(['ok', 'fail']);
const presenceShadowCounters = new Map<string, any>();
for (const op of ALLOWED_PRESENCE_SHADOW_OPS) {
    for (const outcome of ALLOWED_PRESENCE_SHADOW_OUTCOMES) {
        presenceShadowCounters.set(
            `${op}|${outcome}`,
            registry.counter(
                'wsg_presence_shadow_total',
                { ...BASE_LABELS, op, outcome },
                'Presence shadow-write/release outcomes against the dual-write EntityRegistry (per op and outcome).',
            ),
        );
    }
}

function recordPresenceShadow(op: string, outcome: string): void {
    if (!ALLOWED_PRESENCE_SHADOW_OPS.includes(op)) return;
    if (!ALLOWED_PRESENCE_SHADOW_OUTCOMES.includes(outcome)) return;
    const counter = presenceShadowCounters.get(`${op}|${outcome}`);
    if (counter) counter.inc();
}

// Receive-side counterpart of gateway_message_peer_routed_count. Increments
// when an inbound `wsg.channel.<channel>` envelope from another node is
// successfully fanned out to this node's local subscribers (or when the
// fan-out callback throws).
//   - ok:            envelope dispatched to broadcastToLocalChannel without error.
//   - handler_error: fan-out threw (logger + metric only — PeerMessaging
//                    auto-acks regardless so the sender does not retry).
const peerReceivedOk = registry.counter(
    'gateway_message_peer_received_count',
    { ...BASE_LABELS, outcome: 'ok' },
    'Inbound peer-addressed channel deliveries fanned out locally (per-outcome).',
);
const peerReceivedHandlerError = registry.counter(
    'gateway_message_peer_received_count',
    { ...BASE_LABELS, outcome: 'handler_error' },
    'Inbound peer-addressed channel deliveries fanned out locally (per-outcome).',
);

// Wave 8 Phase 6 — channel publish outcome counter. Tracks MessageRouter.sendToChannel
// outcomes. Bounded cardinality:
//   outcome ∈ { 'success', 'rate_limited', 'client_error', 'server_error' }
// Pre-registered so a Prometheus scrape always sees the time-series before
// any traffic.
const ALLOWED_CHANNEL_PUBLISH_OUTCOMES: readonly string[] = Object.freeze([
    'success', 'rate_limited', 'client_error', 'server_error',
]);
const channelPublishCounters = new Map<string, any>();
for (const outcome of ALLOWED_CHANNEL_PUBLISH_OUTCOMES) {
    channelPublishCounters.set(
        outcome,
        registry.counter(
            'gateway_channel_publish_total',
            { ...BASE_LABELS, outcome },
            'MessageRouter.sendToChannel invocation outcomes (per-outcome).',
        ),
    );
}

function recordChannelPublish(outcome: string): void {
    if (!ALLOWED_CHANNEL_PUBLISH_OUTCOMES.includes(outcome)) return;
    const counter = channelPublishCounters.get(outcome);
    if (counter) counter.inc();
}

// Wave 8 Phase 6 — presence action counter. Tracks per-action invocation
// volume across the PresenceService entry points. Bounded cardinality:
//   action ∈ { 'setPresence', 'getPresence', 'heartbeat', 'disconnect' }
const ALLOWED_PRESENCE_ACTIONS: readonly string[] = Object.freeze([
    'setPresence', 'getPresence', 'heartbeat', 'disconnect',
]);
const presenceActionCounters = new Map<string, any>();
for (const action of ALLOWED_PRESENCE_ACTIONS) {
    presenceActionCounters.set(
        action,
        registry.counter(
            'gateway_presence_action_total',
            { ...BASE_LABELS, action },
            'Presence handler entry-point invocation counts (per-action).',
        ),
    );
}

function recordPresenceAction(action: string): void {
    if (!ALLOWED_PRESENCE_ACTIONS.includes(action)) return;
    const counter = presenceActionCounters.get(action);
    if (counter) counter.inc();
}

// Wave 8 Phase 6 — session restore outcome counter. Tracks SessionService.restoreSession()
// branch outcomes. Bounded cardinality:
//   result ∈ { 'success', 'redis_hit', 'local_hit', 'expired', 'miss' }
// Note: 'success' is a roll-up emitted alongside 'redis_hit' or 'local_hit'
// for operators who want the broad success rate without breaking down by tier.
const ALLOWED_SESSION_RESTORE_RESULTS: readonly string[] = Object.freeze([
    'success', 'redis_hit', 'local_hit', 'expired', 'miss',
]);
const sessionRestoreCounters = new Map<string, any>();
for (const result of ALLOWED_SESSION_RESTORE_RESULTS) {
    sessionRestoreCounters.set(
        result,
        registry.counter(
            'gateway_session_restore_outcome_total',
            { ...BASE_LABELS, result },
            'SessionService.restoreSession branch outcomes (per-result).',
        ),
    );
}

function recordSessionRestoreOutcome(result: string): void {
    if (!ALLOWED_SESSION_RESTORE_RESULTS.includes(result)) return;
    const counter = sessionRestoreCounters.get(result);
    if (counter) counter.inc();
}

// PR-W2.4 — leader-elected sweeper telemetry. One counter per (sweeper,
// reason) tuple; bounded cardinality so a malicious or buggy caller can't
// blow up the time-series. `reason` is currently only `not_leader` (the
// sweeper tick fired but this node didn't own the sentinel); future
// reasons (e.g. `disabled`, `error`) can be added here without touching
// call sites.
const ALLOWED_SWEEPERS: readonly string[] = Object.freeze([
    'call_invite', 'presence_stale_clients',
]);
const ALLOWED_CLEANUP_SKIP_REASONS: readonly string[] = Object.freeze(['not_leader']);
const cleanupSkippedCounters = new Map<string, any>();
for (const sweeper of ALLOWED_SWEEPERS) {
    for (const reason of ALLOWED_CLEANUP_SKIP_REASONS) {
        cleanupSkippedCounters.set(
            `${sweeper}|${reason}`,
            registry.counter(
                'cleanup_skipped_total',
                { ...BASE_LABELS, sweeper, reason },
                'Sweeper ticks skipped under leader-election (per sweeper and reason).',
            ),
        );
    }
}

function recordCleanupSkipped(sweeper: string, reason: string): void {
    if (!ALLOWED_SWEEPERS.includes(sweeper)) return;
    if (!ALLOWED_CLEANUP_SKIP_REASONS.includes(reason)) return;
    const counter = cleanupSkippedCounters.get(`${sweeper}|${reason}`);
    if (counter) counter.inc();
}

// Audit #21 — OwnershipCleanupCoordinator dedup-guard telemetry. The
// coordinator suppresses duplicate (kind, roomId) dispatches inside a
// per-instance window so that ownership flapping (lose→gain→lose during
// deploys or the singleton lazy-bootstrap race from audit #20) does not
// re-fire unbounded cleanup handler work. Counts skips so operators can
// graph how often the guard actually kicks in instead of grepping debug
// logs. Bounded cardinality:
//   kind   ∈ { 'lost', 'gained' }       (lifecycle event family — `on`
//                                        prefix dropped vs. the JS handler
//                                        names so the label reads as a
//                                        Prometheus value, not a function)
//   reason ∈ { 'duplicate' }            (only skip reason today; new
//                                        reasons added here without
//                                        touching call sites)
const ALLOWED_COORD_DISPATCH_KINDS: readonly string[] = Object.freeze(['lost', 'gained']);
const ALLOWED_COORD_DISPATCH_SKIP_REASONS: readonly string[] = Object.freeze(['duplicate']);
const coordDispatchSkippedCounters = new Map<string, any>();
for (const kind of ALLOWED_COORD_DISPATCH_KINDS) {
    for (const reason of ALLOWED_COORD_DISPATCH_SKIP_REASONS) {
        coordDispatchSkippedCounters.set(
            `${kind}|${reason}`,
            registry.counter(
                'coord_dispatch_skipped_total',
                { ...BASE_LABELS, kind, reason },
                'OwnershipCleanupCoordinator dispatches skipped by the dedup guard (per kind and reason).',
            ),
        );
    }
}

function recordCoordDispatchSkipped(kind: string, reason: string): void {
    if (!ALLOWED_COORD_DISPATCH_KINDS.includes(kind)) return;
    if (!ALLOWED_COORD_DISPATCH_SKIP_REASONS.includes(reason)) return;
    const counter = coordDispatchSkippedCounters.get(`${kind}|${reason}`);
    if (counter) counter.inc();
}

// PR-W2.7 — multi-node cluster handoff telemetry. One counter per
// (room_class) tuple; `from_node_id` / `to_node_id` are tagged at increment
// time and are bounded in practice by the cluster size (handful of pods).
// `room_class` is the channel-prefix family (chat:/doc:/call:) — NOT the
// full channel id, so a tenant with N rooms does not blow up the time-
// series. We mirror the OWNER_ROUTED_PREFIXES list in message-router (the
// only channel families that flow through the owner-aware routing path),
// plus an `unknown` bucket for any channel id that slips through without
// a recognized prefix (recorded once + warn so we know to extend the list).
//
// Cardinality budget: |room_classes| * |from_nodes| * |to_nodes|
//   ≈ 4 * N * N for an N-pod cluster (chat/doc/call/unknown). At N=10
//   that's 400 series — comfortably within scrape budget.
const ALLOWED_ROOM_CLASSES: readonly string[] = Object.freeze([
    'chat', 'doc', 'call', 'unknown',
]);
const ownerHandoffCounters = new Map<string, any>();
let _ownerHandoffUnknownWarned = false;

function _getOwnerHandoffCounter(fromNodeId: string, toNodeId: string, roomClass: string): any {
    const key = `${fromNodeId}|${toNodeId}|${roomClass}`;
    let counter = ownerHandoffCounters.get(key);
    if (!counter) {
        counter = registry.counter(
            'cluster_owner_handoffs_total',
            { ...BASE_LABELS, from_node_id: fromNodeId, to_node_id: toNodeId, room_class: roomClass },
            'Room-ownership handoffs observed by this node (per from-node, to-node, room-class).',
        );
        ownerHandoffCounters.set(key, counter);
    }
    return counter;
}

function recordOwnerHandoff(fromNodeId: any, toNodeId: any, roomClass: any): void {
    if (typeof fromNodeId !== 'string' || fromNodeId.length === 0) return;
    if (typeof toNodeId !== 'string' || toNodeId.length === 0) return;
    if (typeof roomClass !== 'string' || roomClass.length === 0) return;
    let resolvedClass = roomClass;
    if (!ALLOWED_ROOM_CLASSES.includes(resolvedClass)) {
        // Defensive: bucket into 'unknown' so cardinality stays bounded,
        // but warn once so an operator notices the allow-list needs an
        // edit when a new channel family ships.
        if (!_ownerHandoffUnknownWarned) {
            _ownerHandoffUnknownWarned = true;
            try {
                // eslint-disable-next-line no-console
                console.warn(
                    '[metrics] recordOwnerHandoff: unknown room_class',
                    { roomClass, allowed: ALLOWED_ROOM_CLASSES },
                );
            } catch (_e) { /* noop */ }
        }
        resolvedClass = 'unknown';
    }
    const counter = _getOwnerHandoffCounter(fromNodeId, toNodeId, resolvedClass);
    counter.inc();
}

// Audit #14 (sev-4) — sendToClient delivery-confirmation semantics.
//
// Prior to this counter, MessageRouter.sendToLocalClient silently dropped
// frames whenever the underlying WebSocket was not in OPEN state (e.g. the
// peer-published cross-node fan-out arrived after the local client had
// already disconnected). The publisher node thought the message landed
// because the Redis publish succeeded; the receiver node short-circuited
// without telemetry. This counter restores the observability surface.
//
// Bounded cardinality:
//   reason ∈ ALLOWED_MESSAGE_DROP_REASONS — classifier output for why the
//            frame did not make it onto the wire. Three buckets today:
//   - client_gone     : the clientId is no longer in localClients (most
//                       commonly a cross-node fanout that lost the race
//                       against the client's local unregister).
//   - socket_state    : the ws exists and the entry exists, but readyState
//                       is not OPEN (CONNECTING/CLOSING/CLOSED).
//   - serialize_error : JSON.stringify threw, or ws.send itself threw
//                       (typically EPIPE from a socket that died between
//                       the readyState check and the send call).
//
// Unknown reasons are silently skipped — defensive posture matching the
// other allow-listed counters in this module. The post-PR scope is a
// "delivery-failed" notification back to the publishing peer (so the peer
// can release call-state without waiting for a sweeper); that is NOT in
// this counter's contract — it is observability-only.
const ALLOWED_MESSAGE_DROP_REASONS: readonly string[] = Object.freeze([
    'client_gone', 'socket_state', 'serialize_error',
]);
const messageDropCounters = new Map<string, any>();
for (const reason of ALLOWED_MESSAGE_DROP_REASONS) {
    messageDropCounters.set(
        reason,
        registry.counter(
            'messages_dropped_total',
            { ...BASE_LABELS, reason },
            'Outbound frames dropped before reaching the client socket (per reason).',
        ),
    );
}

function recordMessageDrop(reason: string): void {
    if (!ALLOWED_MESSAGE_DROP_REASONS.includes(reason)) return;
    const counter = messageDropCounters.get(reason);
    if (counter) counter.inc();
}

// PR-W2.7 — peer-publish failure telemetry. One counter per (topic, reason)
// tuple; both labels are bounded by an allow-list.
//   topic  ∈ ALLOWED_PEER_PUBLISH_TOPICS — the logical topic family being
//           published. We deliberately collapse `wsg.channel.<channel>`
//           down to the family name `wsg_channel` so the per-channel id
//           does not leak into label cardinality.
//   reason ∈ ALLOWED_PEER_PUBLISH_FAILURE_REASONS — classifier output for
//           why the publish failed (Redis error, JSON serialization throw,
//           no subscribers, timeout). Unknown reasons are silently skipped
//           after one warn — same defensive posture as recordOwnerHandoff.
const ALLOWED_PEER_PUBLISH_TOPICS: readonly string[] = Object.freeze([
    'wsg_channel',         // wsg.channel.<channel> — owner-aware peer-routed delivery
    'wsg_direct',          // wsg.direct.<node>     — direct-message Redis fan-out
    'wsg_broadcast',       // wsg.broadcast         — broadcast Redis fan-out
    'wsg_user_client',     // user-client membership mirror
    'unknown',
]);
const ALLOWED_PEER_PUBLISH_FAILURE_REASONS: readonly string[] = Object.freeze([
    'redis_error', 'serialization_error', 'no_subscribers', 'timeout', 'unknown',
]);
const peerPublishFailureCounters = new Map<string, any>();
let _peerPublishUnknownTopicWarned = false;
let _peerPublishUnknownReasonWarned = false;
for (const topic of ALLOWED_PEER_PUBLISH_TOPICS) {
    for (const reason of ALLOWED_PEER_PUBLISH_FAILURE_REASONS) {
        peerPublishFailureCounters.set(
            `${topic}|${reason}`,
            registry.counter(
                'peer_publish_failures_total',
                { ...BASE_LABELS, topic, reason },
                'Peer-addressed publishes that failed (per topic family and reason).',
            ),
        );
    }
}

function recordPeerPublishFailure(topic: any, reason: any): void {
    let resolvedTopic = typeof topic === 'string' && topic.length > 0 ? topic : 'unknown';
    if (!ALLOWED_PEER_PUBLISH_TOPICS.includes(resolvedTopic)) {
        if (!_peerPublishUnknownTopicWarned) {
            _peerPublishUnknownTopicWarned = true;
            try {
                // eslint-disable-next-line no-console
                console.warn(
                    '[metrics] recordPeerPublishFailure: unknown topic',
                    { topic, allowed: ALLOWED_PEER_PUBLISH_TOPICS },
                );
            } catch (_e) { /* noop */ }
        }
        resolvedTopic = 'unknown';
    }
    let resolvedReason = typeof reason === 'string' && reason.length > 0 ? reason : 'unknown';
    if (!ALLOWED_PEER_PUBLISH_FAILURE_REASONS.includes(resolvedReason)) {
        if (!_peerPublishUnknownReasonWarned) {
            _peerPublishUnknownReasonWarned = true;
            try {
                // eslint-disable-next-line no-console
                console.warn(
                    '[metrics] recordPeerPublishFailure: unknown reason',
                    { reason, allowed: ALLOWED_PEER_PUBLISH_FAILURE_REASONS },
                );
            } catch (_e) { /* noop */ }
        }
        resolvedReason = 'unknown';
    }
    const counter = peerPublishFailureCounters.get(`${resolvedTopic}|${resolvedReason}`);
    if (counter) counter.inc();
}

/**
 * Classify a thrown error from a peer-addressed publish into one of the
 * bounded `reason` values accepted by recordPeerPublishFailure. Heuristic-
 * only: callers MAY override when they have more context (e.g. an explicit
 * "no_subscribers" signal from the transport).
 */
function classifyPeerPublishError(err: any): string {
    if (!err) return 'unknown';
    const code = (err.code || '').toString();
    const name = (err.name || '').toString();
    const message = ((err.message || '') as string).toLowerCase();
    if (name === 'OperationTimeoutError' || message.includes('timeout') || code === 'ETIMEDOUT') {
        return 'timeout';
    }
    if (name === 'SyntaxError' || name === 'TypeError' && message.includes('json')) {
        return 'serialization_error';
    }
    if (message.includes('no subscribers') || message.includes('no peer') || message.includes('not found')) {
        return 'no_subscribers';
    }
    if (code === 'ECONNREFUSED' || code === 'ECONNRESET' || code === 'EAI_AGAIN' || message.includes('redis')) {
        return 'redis_error';
    }
    return 'unknown';
}

// Wave 8 Phase 3 — API request counter + duration histogram. Stub exports
// added here (Phase 6) to keep tsc green while api-routes.ts adopts them.
// Bounded cardinality:
//   route   ∈ { channel_publish, presence_query, chat_history, activity_history }
//   outcome ∈ { '2xx', '4xx', '5xx', 'error' }
const ALLOWED_API_ROUTES: readonly string[] = Object.freeze([
    'channel_publish', 'presence_query', 'chat_history', 'activity_history',
]);
const ALLOWED_API_OUTCOMES: readonly string[] = Object.freeze([
    '2xx', '4xx', '5xx', 'error',
]);
const apiRequestCounters = new Map<string, any>();
const apiRequestHistograms = new Map<string, any>();
for (const route of ALLOWED_API_ROUTES) {
    for (const outcome of ALLOWED_API_OUTCOMES) {
        const key = `${route}|${outcome}`;
        apiRequestCounters.set(
            key,
            registry.counter(
                'gateway_api_request_total',
                { ...BASE_LABELS, route, outcome },
                'API route invocations (per route and outcome).',
            ),
        );
        apiRequestHistograms.set(
            key,
            registry.histogram(
                'gateway_api_request_duration_seconds',
                { ...BASE_LABELS, route, outcome },
                500,
                'API route handler duration in seconds (p50/p95/p99 via /internal/metrics).',
            ),
        );
    }
}

function classifyApiOutcome(statusCode: number): string {
    if (typeof statusCode !== 'number' || !Number.isFinite(statusCode)) return 'error';
    if (statusCode >= 200 && statusCode < 300) return '2xx';
    if (statusCode >= 400 && statusCode < 500) return '4xx';
    if (statusCode >= 500) return '5xx';
    return 'error';
}

function recordApiRequest(route: string, outcome: string, durationMs: number): void {
    if (!ALLOWED_API_ROUTES.includes(route)) return;
    if (!ALLOWED_API_OUTCOMES.includes(outcome)) return;
    const key = `${route}|${outcome}`;
    const c = apiRequestCounters.get(key);
    if (c) c.inc();
    const h = apiRequestHistograms.get(key);
    if (h && typeof durationMs === 'number' && Number.isFinite(durationMs)) {
        h.observe(durationMs / 1000);
    }
}

// Room occupancy metrics — observability/admin layer. Bounded cardinality
// for `org` label is enforced by the caller (RoomService passes 'default-org'
// when slug-derived org extraction yields nothing). `reason` is hard-coded
// to two values. These are pre-registered LAZILY per-org because we don't
// know the org set up-front; the first call to a helper materializes the
// counter for that org via registry.counter, which is idempotent for the
// same (name, labels) tuple in distributed-core's MetricsRegistry.
//
// All three helpers are no-ops when `count`/`org` are missing or invalid —
// matching the "metrics not configured" contract requested for the room
// wiring (the registry itself is always configured here, but the helpers
// defensively skip bad inputs rather than blowing up the caller).
const ALLOWED_ROOM_LEFT_REASONS: readonly string[] = Object.freeze(['explicit', 'disconnect']);
const roomMemberJoinedCountersByOrg = new Map<string, any>();
const roomMemberLeftCountersByOrgReason = new Map<string, any>();
const roomActiveCount = registry.gauge(
    'room_active_count',
    BASE_LABELS,
    'Number of rooms currently holding one or more members (set on each occupancy-delta flush).',
);

// Pre-register the per-org counters for the default-org so a brand-new
// gateway (no traffic yet) still exposes the series to scrapers and
// dashboards. Tests and dashboards assume these series exist even when
// the value is 0. We seed both counter families for 'default-org' (the
// fallback when slug-derived org extraction yields nothing) and seed
// the leave counter for both allowed reasons so reason-split dashboards
// don't render blank.
(function preregisterRoomCounters() {
    const DEFAULT_ORG = 'default-org';
    roomMemberJoinedCountersByOrg.set(
        DEFAULT_ORG,
        registry.counter(
            'room_member_joined_total',
            { ...BASE_LABELS, org: DEFAULT_ORG },
            'Members joining a room (per-org).',
        ),
    );
    for (const reason of ALLOWED_ROOM_LEFT_REASONS) {
        const key = `${DEFAULT_ORG}|${reason}`;
        roomMemberLeftCountersByOrgReason.set(
            key,
            registry.counter(
                'room_member_left_total',
                { ...BASE_LABELS, org: DEFAULT_ORG, reason },
                'Members leaving a room (per-org and per-reason).',
            ),
        );
    }
})();

function recordRoomMemberJoined(org: string): void {
    if (typeof org !== 'string' || org.length === 0) return;
    let counter = roomMemberJoinedCountersByOrg.get(org);
    if (!counter) {
        counter = registry.counter(
            'room_member_joined_total',
            { ...BASE_LABELS, org },
            'Members joining a room (per-org).',
        );
        roomMemberJoinedCountersByOrg.set(org, counter);
    }
    counter.inc();
}

function recordRoomMemberLeft(org: string, reason: string): void {
    if (typeof org !== 'string' || org.length === 0) return;
    if (!ALLOWED_ROOM_LEFT_REASONS.includes(reason)) return;
    const key = `${org}|${reason}`;
    let counter = roomMemberLeftCountersByOrgReason.get(key);
    if (!counter) {
        counter = registry.counter(
            'room_member_left_total',
            { ...BASE_LABELS, org, reason },
            'Members leaving a room (per-org and per-reason).',
        );
        roomMemberLeftCountersByOrgReason.set(key, counter);
    }
    counter.inc();
}

function setRoomActiveCount(count: number): void {
    if (typeof count !== 'number' || !Number.isFinite(count) || count < 0) return;
    roomActiveCount.set(count);
}

// Activity publish failure counter — wave2-gw-5. Increments once per
// `activity.recorded` payload that exhausted all message-queue publish
// retries. Single time-series (no per-eventType label, to keep cardinality
// bounded). Operators alert on rate(activity_publish_failures_total[5m]) > 0
// — non-zero means durable analytics/replay copy is at risk for some events
// while message-queue is unhealthy. The live WS broadcast is unaffected.
const activityPublishFailuresTotal = registry.counter(
    'activity_publish_failures_total',
    BASE_LABELS,
    'Activity.recorded publishes that exhausted all message-queue retry attempts.',
);

function recordActivityPublishFailure(): void {
    activityPublishFailuresTotal.inc();
}

// Cluster membership gauge — surfaced from nodeManager.getClusterInfo() so
// operators can answer "how many gateway pods are alive right now?" without
// scraping every pod individually. Set by the periodic heartbeat tick in
// node-manager; falls to 1 (this node) when Redis is disconnected.
const clusterMemberCount = registry.gauge(
    'wsg_cluster_member_count',
    BASE_LABELS,
    'Number of gateway nodes currently in the Redis-backed cluster registry.',
);

function recordClusterMemberCount(count: number): void {
    if (typeof count !== 'number' || count < 0 || !Number.isFinite(count)) return;
    clusterMemberCount.set(count);
}

// PR-W3.4 — split-brain detection counter. Increments when the combined
// cluster-health verdict (gossip + Redis-register + Redis reachability)
// resolves to `partitioned`. Bounded cardinality: `from` is enumerated.
//   from='gossip' → register reports ≥1 peer, gossip reports 0 (this
//                   node is gossip-isolated)
//   from='redis'  → gossip reports ≥1 peer, register reports 0 (the
//                   Redis state store can't see our peers)
//   from='both'   → both substrates report 0 peers at N>1, OR a
//                   neither-or-both case where the substrates can't
//                   agree authoritatively
// See src/cluster/cluster-health.ts for the full state machine.
const ALLOWED_SPLIT_BRAIN_SOURCES: readonly string[] = Object.freeze(['gossip', 'redis', 'both']);
const splitBrainDetectedCounters = new Map<string, any>();
for (const from of ALLOWED_SPLIT_BRAIN_SOURCES) {
    splitBrainDetectedCounters.set(
        from,
        registry.counter(
            'cluster_split_brain_detected_total',
            { ...BASE_LABELS, from },
            'Cluster-health verdicts that resolved to `partitioned` (per substrate source).',
        ),
    );
}

function recordSplitBrainDetected(from: string): void {
    if (!ALLOWED_SPLIT_BRAIN_SOURCES.includes(from)) return;
    const counter = splitBrainDetectedCounters.get(from);
    if (counter) counter.inc();
}

// EKS finding #18 — connection-saturation readiness shedding.
//
// wsg_live_connections          (gauge)   — current live WS connections on
//     this pod, as seen by the readiness-probe saturation tier. Lets an
//     operator watch a pod approach its high-watermark and correlate the
//     NotReady/Ready endpoint transitions with real load.
// wsg_readiness_shedding_entered_total (counter) — number of times this pod
//     TRANSITIONED into connection-saturation shedding (serving→shedding). One
//     tick per episode (not per probe), so the rate reads as "how often did
//     this pod hit its connection ceiling and shed". Pairs with the gauge to
//     tell "briefly grazed the watermark" from "pinned at capacity".
//
// Both are pod-local and unlabeled beyond BASE_LABELS — bounded cardinality.
const liveConnectionsGauge = registry.gauge(
    'wsg_live_connections',
    BASE_LABELS,
    'Current live WebSocket connections on this pod (readiness saturation tier, EKS #18).',
);

function setLiveConnections(count: number): void {
    if (typeof count !== 'number' || count < 0 || !Number.isFinite(count)) return;
    liveConnectionsGauge.set(Math.floor(count));
}

const readinessSheddingEnteredTotal = registry.counter(
    'wsg_readiness_shedding_entered_total',
    BASE_LABELS,
    'Times this pod entered connection-saturation readiness shedding (serving→shedding transition, EKS #18).',
);

function recordReadinessSheddingEntered(): void {
    readinessSheddingEnteredTotal.inc();
}

// EKS finding #18 (cross-ref #12 + #16) — event-loop-lag saturation signal.
//
// wsg_event_loop_lag_seconds (gauge) — the p99 event-loop delay observed by
//     the shared perf_hooks monitor (src/observability/liveness.ts), in
//     SECONDS. This is the PRIMARY saturation signal that now drives readiness
//     shedding: finding #12 measured the real per-pod wall at ~60-70 clients/
//     half-core (≈130 full-core), and finding #16 showed /livez itself starts
//     timing out once the loop is starved — i.e. event-loop lag is the honest
//     proxy for CPU saturation, while a static connection count is NOT (the
//     old MAX_TOTAL_CONNECTIONS cap fired ~25x too late). Operators graph this
//     against WSG_READINESS_LAG_SHED_MS to see how close a pod runs to the
//     shed threshold. Pod-local, BASE_LABELS only — bounded cardinality.
const eventLoopLagSeconds = registry.gauge(
    'wsg_event_loop_lag_seconds',
    BASE_LABELS,
    'p99 event-loop delay (seconds) — the CPU-saturation signal driving readiness shedding (EKS #18/#12/#16).',
);

function setEventLoopLagSeconds(seconds: number): void {
    if (typeof seconds !== 'number' || seconds < 0 || !Number.isFinite(seconds)) return;
    eventLoopLagSeconds.set(seconds);
}

// EKS finding #18 / observability gap — connection-capacity gauge.
//
// wsg_connection_capacity (gauge) — the configured MAX_TOTAL_CONNECTIONS for
//     this pod. Set ONCE at boot from server.ts. The dashboard's capacity line
//     and the SLO saturation alert read this series instead of hardcoding a
//     ×65 multiplier, so they stay self-describing when an operator overrides
//     the cap via the MAX_TOTAL_CONNECTIONS env. Pod-local, BASE_LABELS only.
const connectionCapacityGauge = registry.gauge(
    'wsg_connection_capacity',
    BASE_LABELS,
    'Configured MAX_TOTAL_CONNECTIONS for this pod (capacity line + SLO saturation alert denominator).',
);

function setConnectionCapacity(capacity: number): void {
    if (typeof capacity !== 'number' || capacity < 0 || !Number.isFinite(capacity)) return;
    connectionCapacityGauge.set(Math.floor(capacity));
}

// EKS finding (observability gap, SLO2) — fan-out delivery latency histogram.
//
// wsg_fanout_delivery_latency_seconds (histogram) — sender-stamp→local-send
//     latency on the WS egress path. The swarm embeds metadata.t (send
//     timestamp, ms epoch) in presence/cursor frames; the egress funnel
//     (MessageRouter.sendToLocalClient) observes (now - t)/1000 into this
//     histogram whenever a frame carries that timestamp. This is the
//     in-Prometheus version of the p95 the external swarm measures (SLO2),
//     which previously could NOT be measured server-side. Bounded cardinality:
//     no labels beyond BASE_LABELS. Observe is cheap — a subtraction + reservoir
//     push, no per-frame allocation. Reservoir maxSamples matches the other
//     gateway histograms (p50/p95/p99 via /internal/metrics).
const fanoutDeliveryLatencyHistogram = registry.histogram(
    'wsg_fanout_delivery_latency_seconds',
    BASE_LABELS,
    500,
    'Sender-stamp→local-send latency (seconds) on the WS egress path, observed when a frame carries metadata.t (SLO2).',
);

function observeFanoutDeliveryLatency(seconds: number): void {
    // Defensive: only observe finite, non-negative values. A clock-skew or
    // bad-timestamp frame (now < t) yields a negative value we drop rather
    // than poison the reservoir. Caller is on the hot send path — keep cheap.
    if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return;
    fanoutDeliveryLatencyHistogram.observe(seconds);
}

function recordConnection(delta: number): void {
    if (delta > 0) activeConnections.inc(delta);
    else if (delta < 0) activeConnections.dec(-delta);
}

function recordMessage(): void {
    messagesTotal.inc();
}

function recordReconnectionAttempt(): void {
    reconnectAttemptsTotal.inc();
}

function recordReconnectionSuccess(): void {
    reconnectSuccessesTotal.inc();
}

function recordReconnectionFailure(): void {
    reconnectFailuresTotal.inc();
}

function recordConnectionFailure(): void {
    connectionFailuresTotal.inc();
}

function recordPipelineTrigger(): void {
    pipelineTriggersTotal.inc();
}

function recordPipelineApproval(): void {
    pipelineApprovalsTotal.inc();
}

function recordPipelineCancel(): void {
    pipelineCancelsTotal.inc();
}

function recordPipelineError(): void {
    pipelineErrorsTotal.inc();
}

function recordPeerRoutedOk(): void {
    peerRoutedOk.inc();
}

function recordPeerRoutedFallback(): void {
    peerRoutedFailed.inc();
}

function recordPeerReceivedOk(): void {
    peerReceivedOk.inc();
}

function recordPeerReceivedHandlerError(): void {
    peerReceivedHandlerError.inc();
}

// Renders the registry snapshot as Prometheus 0.0.4 text format.
// Suitable for `Content-Type: text/plain; version=0.0.4; charset=utf-8`.
// Canonical helper from distributed-core (see docs/observability/prometheus.md
// in the library); replaces the older `new MetricsExporter(registry)` pattern.
function renderPrometheusText(): string {
    return formatPrometheus(registry.getSnapshot());
}

// Returns the singleton MetricsRegistry for callers that want to register
// additional metrics inline (e.g., a feature module wanting a custom counter).
function getRegistry(): MetricsRegistry {
    return registry;
}

// Bounded enum: cardinality of the `queue` label is gateway-owned (the
// distributed-core library does not enforce a cap). Adding a fourth queue
// requires a deliberate edit here — it must NOT be a tenant id, run id,
// or any other unbounded identifier.
const ALLOWED_QUEUE_NAMES: readonly string[] = Object.freeze(['run-queue', 'trigger-queue', 'dlq']);
const queueMetricsByName = new Map<string, any>();

function getQueueMetrics(queueName: string): any {
    if (!ALLOWED_QUEUE_NAMES.includes(queueName)) {
        throw new Error(
            `getQueueMetrics: unknown queueName ${JSON.stringify(queueName)}; allowed: ${ALLOWED_QUEUE_NAMES.join(', ')}`,
        );
    }
    let metrics = queueMetricsByName.get(queueName);
    if (!metrics) {
        const { QueueMetrics } = require('distributed-core/messaging-queue') as any;
        metrics = new QueueMetrics({ registry, queueName });
        queueMetricsByName.set(queueName, metrics);
    }
    return metrics;
}

// B1 (WSG_COALESCE_FANOUT) — presence/cursor fan-out coalescing telemetry.
// One counter/histogram per frame_type; cardinality bounded by the
// allow-list (only presence + cursor frames are ever coalescible).
//   gateway_fanout_coalesce_flushes_total  — coalesce windows flushed.
//   gateway_fanout_coalesce_absorbed_total — frames absorbed (coalesced
//       away): batchSize - 1 per flush, i.e. publishes that did NOT hit
//       the local/Redis fan-out paths because a newer frame replaced them.
//   gateway_fanout_coalesce_batch_size     — frames per flushed window
//       (p50/p95/p99 via /internal/metrics); 1 == window saved nothing.
const ALLOWED_COALESCE_FRAME_TYPES: readonly string[] = Object.freeze(['presence', 'cursor']);
const fanoutCoalesceFlushCounters = new Map<string, any>();
const fanoutCoalesceAbsorbedCounters = new Map<string, any>();
const fanoutCoalesceBatchHistograms = new Map<string, any>();
for (const frameType of ALLOWED_COALESCE_FRAME_TYPES) {
    fanoutCoalesceFlushCounters.set(
        frameType,
        registry.counter(
            'gateway_fanout_coalesce_flushes_total',
            { ...BASE_LABELS, frame_type: frameType },
            'Coalesce windows flushed by the presence/cursor fan-out coalescer.',
        ),
    );
    fanoutCoalesceAbsorbedCounters.set(
        frameType,
        registry.counter(
            'gateway_fanout_coalesce_absorbed_total',
            { ...BASE_LABELS, frame_type: frameType },
            'Frames coalesced away (absorbed by a newer frame) before fan-out.',
        ),
    );
    fanoutCoalesceBatchHistograms.set(
        frameType,
        registry.histogram(
            'gateway_fanout_coalesce_batch_size',
            { ...BASE_LABELS, frame_type: frameType },
            500,
            'Frames per flushed coalesce window (1 == no savings).',
        ),
    );
}

function recordFanoutCoalesceFlush(frameType: any, batchSize: number): void {
    if (typeof frameType !== 'string' || !ALLOWED_COALESCE_FRAME_TYPES.includes(frameType)) return;
    if (!Number.isFinite(batchSize) || batchSize < 1) return;
    const flushes = fanoutCoalesceFlushCounters.get(frameType);
    if (flushes) flushes.inc();
    if (batchSize > 1) {
        const absorbed = fanoutCoalesceAbsorbedCounters.get(frameType);
        if (absorbed) absorbed.inc(batchSize - 1);
    }
    const h = fanoutCoalesceBatchHistograms.get(frameType);
    if (h) h.observe(batchSize);
}

// EKS finding #12 — egress load shedding (WSG_EGRESS_SHEDDING). Frames dropped
// at the per-client socket funnel because ws.bufferedAmount was already over
// the watermark: the consumer can't keep up and a late latest-wins frame is
// worse than a dropped one.
//
// Bounded cardinality:
//   frame_type ∈ ALLOWED_SHED_FRAME_TYPES — only latest-wins, self-healing
//                frame types are ever shed (presence/cursor). Same closed set
//                as the coalescer; no per-client or per-channel labels.
//
// Unknown frame types are silently skipped (defensive posture matching the
// other allow-listed counters in this module). A non-zero rate here is the
// operator's signal that pods are at the egress wall — pair with the
// per-pod CPU throttle metric.
const ALLOWED_SHED_FRAME_TYPES: readonly string[] = Object.freeze(['presence', 'cursor']);
const framesShedCounters = new Map<string, any>();
for (const frameType of ALLOWED_SHED_FRAME_TYPES) {
    framesShedCounters.set(
        frameType,
        registry.counter(
            'wsg_frames_shed_total',
            { ...BASE_LABELS, frame_type: frameType },
            'Latest-wins frames dropped at the client socket egress funnel because ws.bufferedAmount exceeded the shed watermark (WSG_EGRESS_SHEDDING).',
        ),
    );
}

function recordFrameShed(frameType: any): void {
    if (typeof frameType !== 'string' || !ALLOWED_SHED_FRAME_TYPES.includes(frameType)) return;
    const counter = framesShedCounters.get(frameType);
    if (counter) counter.inc();
}

// EKS finding #15 — aggregate send-admission for lossless classes
// (WSG_SEND_ADMISSION). Lossless inbound publishes (chat send / crdt update)
// admitted or rejected by the node-wide token bucket. Chat can't shed or
// coalesce, so admission is its only backpressure; this counter is the
// operator's signal that the pod hit the aggregate publish wall.
//
// Bounded cardinality:
//   outcome     ∈ ALLOWED_SEND_ADMISSION_OUTCOMES { admitted, rejected }
//   frame_class ∈ ALLOWED_SEND_ADMISSION_FRAME_CLASSES { chat, crdt }
// = 4 time-series. Pre-registered so a Prometheus scrape always sees all four
// even before traffic. Unknown values are silently skipped — defensive
// posture matching the other allow-listed counters in this module.
const ALLOWED_SEND_ADMISSION_OUTCOMES: readonly string[] = Object.freeze(['admitted', 'rejected']);
const ALLOWED_SEND_ADMISSION_FRAME_CLASSES: readonly string[] = Object.freeze(['chat', 'crdt']);
const sendAdmissionCounters = new Map<string, any>();
for (const outcome of ALLOWED_SEND_ADMISSION_OUTCOMES) {
    for (const frameClass of ALLOWED_SEND_ADMISSION_FRAME_CLASSES) {
        sendAdmissionCounters.set(
            `${outcome}|${frameClass}`,
            registry.counter(
                'wsg_send_admission_total',
                { ...BASE_LABELS, outcome, frame_class: frameClass },
                'Lossless inbound publishes (chat send / crdt update) admitted or rejected by the node-wide aggregate send-admission bucket (WSG_SEND_ADMISSION).',
            ),
        );
    }
}

function recordSendAdmission(outcome: string, frameClass: string): void {
    if (!ALLOWED_SEND_ADMISSION_OUTCOMES.includes(outcome)) return;
    if (!ALLOWED_SEND_ADMISSION_FRAME_CLASSES.includes(frameClass)) return;
    const counter = sendAdmissionCounters.get(`${outcome}|${frameClass}`);
    if (counter) counter.inc();
}

// B2 (WSG_HINTED_HANDOFF) — owner-routed peer-send hinted-handoff telemetry.
// Bounded cardinality: NO per-peer labels (peer ids are pod names — an
// unbounded set under autoscaling); the queue-depth gauge is the AGGREGATE
// across all peers for the same reason.
//   gateway_hinted_handoff_enqueued_total           — frames queued for an
//       unreachable owner peer instead of degrading to broadcast.
//   gateway_hinted_handoff_replayed_total           — queued frames replayed
//       to a recovered owner peer, in order.
//   gateway_hinted_handoff_broadcast_fallback_total — frames flushed to the
//       Redis broadcast worst case, per bounded reason:
//         expired         — frame sat queued longer than the entry TTL
//         overflow        — per-peer cap hit; the oldest frame flushed
//         ownership_moved — room owner changed while the frame was queued
//   gateway_hinted_handoff_queue_depth              — frames currently
//       queued across all peers (aggregate gauge).
const ALLOWED_HINTED_HANDOFF_FALLBACK_REASONS: readonly string[] = Object.freeze([
    'expired', 'overflow', 'ownership_moved',
]);
const hintedHandoffEnqueuedTotal = registry.counter(
    'gateway_hinted_handoff_enqueued_total',
    BASE_LABELS,
    'Owner-routed frames queued for an unreachable peer instead of broadcast.',
);
const hintedHandoffReplayedTotal = registry.counter(
    'gateway_hinted_handoff_replayed_total',
    BASE_LABELS,
    'Queued owner-routed frames successfully replayed to a recovered peer.',
);
const hintedHandoffFallbackCounters = new Map<string, any>();
for (const reason of ALLOWED_HINTED_HANDOFF_FALLBACK_REASONS) {
    hintedHandoffFallbackCounters.set(
        reason,
        registry.counter(
            'gateway_hinted_handoff_broadcast_fallback_total',
            { ...BASE_LABELS, reason },
            'Queued owner-routed frames flushed to Redis broadcast (worst case, never dropped).',
        ),
    );
}
const hintedHandoffQueueDepth = registry.gauge(
    'gateway_hinted_handoff_queue_depth',
    BASE_LABELS,
    'Frames currently queued across all peers in the owner-send hinted-handoff queue.',
);

function recordHintedHandoffEnqueued(): void {
    hintedHandoffEnqueuedTotal.inc();
}

function recordHintedHandoffReplayed(): void {
    hintedHandoffReplayedTotal.inc();
}

function recordHintedHandoffBroadcastFallback(reason: any): void {
    if (typeof reason !== 'string') return;
    const counter = hintedHandoffFallbackCounters.get(reason);
    if (counter) counter.inc();
}

function setHintedHandoffQueueDepth(depth: number): void {
    if (typeof depth !== 'number' || !Number.isFinite(depth) || depth < 0) return;
    hintedHandoffQueueDepth.set(depth);
}

// HTTP request duration histogram. Pre-registered for bounded cardinality:
//   route        ∈ ALLOWED_HTTP_ROUTES (normalized from raw URL path)
//   method       ∈ { 'GET', 'POST' }
//   status_class ∈ { '2xx', '4xx', '5xx' }
// Observe in seconds (Prometheus convention). Operators query p99 via:
//   histogram_quantile(0.99, rate(gateway_http_request_duration_seconds_bucket[5m]))
// (PrometheusExporter reconstructs _bucket series from the p-tile snapshot.)
const ALLOWED_HTTP_ROUTES: readonly string[] = Object.freeze([
    'health', 'cluster', 'stats', 'metrics', 'internal_metrics',
    'internal_postmortem', 'hooks_pipeline', 'static', 'unknown',
]);
const ALLOWED_HTTP_METHODS: readonly string[] = Object.freeze(['GET', 'POST']);
const ALLOWED_HTTP_STATUS_CLASSES: readonly string[] = Object.freeze(['2xx', '4xx', '5xx']);

const httpDurationHistograms = new Map<string, any>();
for (const route of ALLOWED_HTTP_ROUTES) {
    for (const method of ALLOWED_HTTP_METHODS) {
        for (const statusClass of ALLOWED_HTTP_STATUS_CLASSES) {
            httpDurationHistograms.set(
                `${route}|${method}|${statusClass}`,
                registry.histogram(
                    'gateway_http_request_duration_seconds',
                    { ...BASE_LABELS, route, method, status_class: statusClass },
                    500,
                    'HTTP request duration in seconds (p50/p95/p99 via /internal/metrics).',
                ),
            );
        }
    }
}

function normalizeHttpRoute(urlPath: string, method: string): string {
    if (urlPath === '/health') return 'health';
    if (urlPath === '/cluster') return 'cluster';
    if (urlPath === '/stats') return 'stats';
    if (urlPath === '/metrics') return 'metrics';
    if (urlPath === '/internal/metrics') return 'internal_metrics';
    if (urlPath === '/internal/postmortem') return 'internal_postmortem';
    if (urlPath.startsWith('/hooks/pipeline/')) return 'hooks_pipeline';
    if (method === 'GET') return 'static';
    return 'unknown';
}

function normalizeHttpStatusClass(statusCode: number): string {
    if (statusCode >= 200 && statusCode < 300) return '2xx';
    if (statusCode >= 400 && statusCode < 500) return '4xx';
    return '5xx';
}

function recordHttpDuration(urlPath: string, method: string, statusCode: number, durationMs: number): void {
    const route = normalizeHttpRoute(urlPath, method);
    const normalizedMethod = ALLOWED_HTTP_METHODS.includes(method) ? method : 'GET';
    const statusClass = normalizeHttpStatusClass(statusCode);
    const h = httpDurationHistograms.get(`${route}|${normalizedMethod}|${statusClass}`);
    if (h) h.observe(durationMs / 1000);
}

export {
    recordConnection,
    recordMessage,
    recordReconnectionAttempt,
    recordReconnectionSuccess,
    recordReconnectionFailure,
    recordConnectionFailure,
    recordConnectionRejection,
    ALLOWED_CONNECTION_REJECTION_REASONS,
    recordServiceRejection,
    ALLOWED_SERVICE_REJECTION_REASONS,
    recordPreSessionFrame,
    ALLOWED_PRE_SESSION_FRAME_OUTCOMES,
    recordPipelineTrigger,
    recordPipelineApproval,
    recordPipelineCancel,
    recordPipelineError,
    recordPeerRoutedOk,
    recordPeerRoutedFallback,
    recordPeerReceivedOk,
    recordPeerReceivedHandlerError,
    recordCallAction,
    recordDisconnect,
    recordWritebackOutcome,
    recordCrdtSnapshot,
    recordCrdtSnapshotSkipped,
    ALLOWED_SNAPSHOT_SKIP_REASONS,
    recordChatWriteSkipped,
    recordRunLedgerResolution,
    ALLOWED_CHAT_WRITE_SKIP_REASONS,
    recordCrdtHotCacheSkipped,
    ALLOWED_HOTCACHE_SKIP_REASONS,
    recordPresenceShadow,
    recordActivityPublishFailure,
    recordClusterMemberCount,
    recordChannelPublish,
    recordPresenceAction,
    recordSessionRestoreOutcome,
    ALLOWED_CHANNEL_PUBLISH_OUTCOMES,
    ALLOWED_PRESENCE_ACTIONS,
    ALLOWED_SESSION_RESTORE_RESULTS,
    recordApiRequest,
    classifyApiOutcome,
    ALLOWED_API_ROUTES,
    ALLOWED_API_OUTCOMES,
    classifyCloseCode,
    renderPrometheusText,
    getRegistry,
    getQueueMetrics,
    ALLOWED_QUEUE_NAMES,
    ALLOWED_CALL_ACTIONS,
    ALLOWED_CALL_TARGET_KINDS,
    ALLOWED_DISCONNECT_CODE_CLASSES,
    ALLOWED_WRITEBACK_OUTCOMES,
    ALLOWED_SNAPSHOT_OUTCOMES,
    ALLOWED_SNAPSHOT_SOURCES,
    ALLOWED_PRESENCE_SHADOW_OPS,
    ALLOWED_PRESENCE_SHADOW_OUTCOMES,
    recordHttpDuration,
    ALLOWED_HTTP_ROUTES,
    ALLOWED_HTTP_METHODS,
    ALLOWED_HTTP_STATUS_CLASSES,
    recordRoomMemberJoined,
    recordRoomMemberLeft,
    setRoomActiveCount,
    ALLOWED_ROOM_LEFT_REASONS,
    recordCleanupSkipped,
    ALLOWED_SWEEPERS,
    ALLOWED_CLEANUP_SKIP_REASONS,
    recordCoordDispatchSkipped,
    ALLOWED_COORD_DISPATCH_KINDS,
    ALLOWED_COORD_DISPATCH_SKIP_REASONS,
    recordOwnerHandoff,
    ALLOWED_ROOM_CLASSES,
    recordPeerPublishFailure,
    classifyPeerPublishError,
    ALLOWED_PEER_PUBLISH_TOPICS,
    ALLOWED_PEER_PUBLISH_FAILURE_REASONS,
    recordMessageDrop,
    ALLOWED_MESSAGE_DROP_REASONS,
    recordFanoutCoalesceFlush,
    ALLOWED_COALESCE_FRAME_TYPES,
    recordFrameShed,
    ALLOWED_SHED_FRAME_TYPES,
    recordSendAdmission,
    ALLOWED_SEND_ADMISSION_OUTCOMES,
    ALLOWED_SEND_ADMISSION_FRAME_CLASSES,
    recordHintedHandoffEnqueued,
    recordHintedHandoffReplayed,
    recordHintedHandoffBroadcastFallback,
    setHintedHandoffQueueDepth,
    ALLOWED_HINTED_HANDOFF_FALLBACK_REASONS,
    recordSplitBrainDetected,
    ALLOWED_SPLIT_BRAIN_SOURCES,
    setLiveConnections,
    recordReadinessSheddingEntered,
    setEventLoopLagSeconds,
    setConnectionCapacity,
    observeFanoutDeliveryLatency,
    // Cell-architecture Phase 1 — the resolved cell id (empty string when
    // CELL_ID is unset) + the constant base labels stamped on every metric.
    // Exported so tests can assert the `cell` label is present iff CELL_ID set.
    CELL_ID,
    BASE_LABELS,
};
