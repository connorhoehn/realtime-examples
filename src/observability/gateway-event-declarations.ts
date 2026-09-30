// gateway/src/observability/gateway-event-declarations.ts
//
// Single source of truth for the WS frame types the realtime-examples emits
// to connected clients. Each entry is an event-catalog EventDeclaration
// (`transport: 'signal'`, `producer: 'websocket-gateway'`).
//
// Phase 56 of v6.0 (.planning/ROADMAP.md). These declarations cover every
// `type:` value the gateway emits via ws.send / broadcastBatch / etc.; they
// are intentionally LOOSE today (additive-first per event-catalog's
// CONSTITUTION) and will be tightened over time as consumers begin relying
// on them.
//
// Runtime catalog registration (instantiating EventCatalog + calling
// catalog.declare for each entry on startup) is deliberately deferred to a
// follow-on phase — declaring as static data now gives:
//   - documentation,
//   - a reference fixture for consumer tests in sibling repos,
//   - pre-staged data for E4 strict-mode enforcement (when it lands), and
//   - a single edit point when frame shapes evolve.

// wave2-gw-4: pull canonical pipeline declarations from event-catalog
// instead of redeclaring inline. These names are the *inner* events
// (e.g. `pipeline.approval.requested`, `pipeline:step:started`) that
// distributed-core's PipelineExecutor emits and the gateway re-broadcasts
// inside its `pipeline:event` WS frame. The gateway is the "carrier",
// not the producer — `producer` on each import is `distributed-core`
// (and/or `platform-api` for the durable side of approvals).
//
// wave19-b1: also pull the canonical gatewaySignalDeclarations from
// event-catalog. These are per-action granular declarations (e.g.
// `ws.chat.message`, `ws.cursor.update`) that complement the
// broader type-level WS_FRAME_DECLARATIONS (e.g. `chat`, `cursor`).
// Sourced from event-catalog/declarations/gateway-signal.ts.
//
// Wrap the require so older versions of `@connorhoehn/event-catalog`
// (pre-wave1 — exports only EventCatalog/envelopes) degrade gracefully:
// the gateway keeps booting, just without the inner-event declarations.
let importedPipelineDeclarations: any[] = [];
let importedGatewaySignalDeclarations: any[] = [];
try {
    // eslint-disable-next-line global-require
    const ec = require('@connorhoehn/event-catalog') as any;
    if (Array.isArray(ec.pipelineDeclarations)) {
        importedPipelineDeclarations = importedPipelineDeclarations.concat(ec.pipelineDeclarations);
    }
    if (Array.isArray(ec.pipelineP1Declarations)) {
        importedPipelineDeclarations = importedPipelineDeclarations.concat(ec.pipelineP1Declarations);
    }
    // v0.3.12+: P2 events (run:started, run:completed, run:failed, join:*, etc.)
    if (Array.isArray(ec.pipelineP2Declarations)) {
        importedPipelineDeclarations = importedPipelineDeclarations.concat(ec.pipelineP2Declarations);
    }
    // v0.3.12+: Raft state machine declarations (pipeline:raft:run:* namespace).
    if (Array.isArray(ec.pipelineRaftDeclarations)) {
        importedPipelineDeclarations = importedPipelineDeclarations.concat(ec.pipelineRaftDeclarations);
    }
    // wave19-b1: gateway-signal declarations — live in the declarations
    // sub-module (not re-exported from the main index). The package exports
    // map only exposes '.', so we resolve the dist root via require.resolve
    // and require the declarations file directly. Graceful fallback for older
    // builds without gateway-signal.ts.
    try {
        // eslint-disable-next-line global-require
        const path = require('path') as typeof import('path');
        // eslint-disable-next-line global-require
        const ecDist = path.dirname(require.resolve('@connorhoehn/event-catalog'));
        // eslint-disable-next-line global-require
        const ecDecls = require(path.join(ecDist, 'declarations/index')) as any;
        if (Array.isArray(ecDecls.gatewaySignalDeclarations)) {
            importedGatewaySignalDeclarations = ecDecls.gatewaySignalDeclarations;
        }
    } catch (_declErr) {
        // Older builds without gateway-signal.ts — degrade silently.
        importedGatewaySignalDeclarations = [];
    }
} catch (_err) {
    importedPipelineDeclarations = [];
    importedGatewaySignalDeclarations = [];
}

// CONTRACT IDENTIFIER — deliberately NOT renamed with the project
// (2026-08-22 realtime-examples rename). This string is the producer
// name in the shared @connorhoehn/event-catalog registry: peer services
// match on it and the imported declarations still carry
// 'websocket-gateway'. Changing it requires an event-catalog release
// plus a coordinated consumer rollout, not a project rename.
const PRODUCER = 'websocket-gateway';

/**
 * Helper for the structural shape every gateway WS frame carries.
 * Each frame is a JSON object with a `type` discriminator at the top level;
 * `action` discriminates sub-types within a service; `channel` is present
 * when the frame is room-scoped; `timestamp` is always an ISO-8601 string
 * for outbound frames the gateway constructs.
 *
 * Most declarations extend this with `additionalProperties: true` so the
 * existing varied payloads still validate. Tightening per-frame is a
 * follow-on.
 */
function baseFrameSchema(typeLiteral: string, extraProperties: Record<string, any> = {}): Record<string, any> {
    return {
        type: 'object',
        properties: {
            type: { const: typeLiteral },
            action: { type: 'string' },
            channel: { type: 'string' },
            timestamp: { type: 'string' },
            ...extraProperties,
        },
        required: ['type'],
        additionalProperties: true,
    };
}

/**
 * WS FRAMES — declarations for the structural frames the gateway emits to
 * connected clients. Each has a top-level `type` const discriminator that
 * matches the declaration name.
 */
/**
 * Phase E7 (EC v0.3.12) — explicit namespace for gateway WS frames.
 *
 * All WS_FRAME_DECLARATIONS use `namespace: 'ws'`. This is the namespace
 * that `registry.list({ namespace: 'ws' })` uses to scope outbound-payload
 * schema pre-loading in the message-router — pipeline inner events live in
 * the `pipeline` namespace and do not need outbound WS validation.
 *
 * The EC registry auto-derives the namespace from the event name when the
 * field is omitted, but explicit declaration is preferred to make intent
 * clear and to survive future naming changes.
 */
const WS_NAMESPACE = 'ws';

const WS_FRAME_DECLARATIONS: any[] = [
    // ---- core service frames (one per validator-whitelisted service) ----
    {
        name: 'chat',
        namespace: WS_NAMESPACE,
        schema: baseFrameSchema('chat'),
        transport: 'signal',
        producer: PRODUCER,
        description: 'Chat lifecycle + delivery confirmations (joined/left/sent/received).',
        tags: ['service:chat'],
    },
    {
        name: 'presence',
        namespace: WS_NAMESPACE,
        schema: baseFrameSchema('presence'),
        transport: 'signal',
        producer: PRODUCER,
        description: 'Presence state changes + presence query responses.',
        tags: ['service:presence'],
    },
    {
        name: 'cursor',
        namespace: WS_NAMESPACE,
        schema: baseFrameSchema('cursor'),
        transport: 'signal',
        producer: PRODUCER,
        description: 'Collaborative cursor position updates per channel.',
        tags: ['service:cursor'],
    },
    {
        name: 'reaction',
        namespace: WS_NAMESPACE,
        schema: baseFrameSchema('reaction'),
        transport: 'signal',
        producer: PRODUCER,
        description: 'Ephemeral emoji reactions broadcast to channel members.',
        tags: ['service:reaction'],
    },
    {
        name: 'social',
        namespace: WS_NAMESPACE,
        schema: baseFrameSchema('social'),
        transport: 'signal',
        producer: PRODUCER,
        description: 'Real-time social events relayed from platform-api (post/comment/like/member).',
        tags: ['service:social'],
    },
    {
        name: 'activity',
        namespace: WS_NAMESPACE,
        schema: baseFrameSchema('activity'),
        transport: 'signal',
        producer: PRODUCER,
        description: 'Activity-feed lifecycle frames (subscribe/unsubscribe confirmations).',
        tags: ['service:activity'],
    },
    {
        name: 'document-events',
        namespace: WS_NAMESPACE,
        schema: baseFrameSchema('document-events'),
        transport: 'signal',
        producer: PRODUCER,
        description: 'Document-level lifecycle events (renames, deletes, ownership).',
        tags: ['service:document-events'],
    },
    {
        name: 'document-folders',
        namespace: WS_NAMESPACE,
        schema: baseFrameSchema('document-folders'),
        transport: 'signal',
        producer: PRODUCER,
        description: 'Document folders service (documents-folders R1). Its frames are document-folders:list / :read / :result / :event (hub doc-folders:<orgId>; events are id-only signals — folderUpserted {folderId, version}, folderDeleted {folderId}, documentsMoved {documentIds, versions} — and each client re-reads the named ids per viewer with the read action).',
        tags: ['service:document-folders'],
    },
    {
        name: 'doc-work',
        namespace: WS_NAMESPACE,
        schema: baseFrameSchema('doc-work'),
        transport: 'signal',
        producer: PRODUCER,
        description: 'Documents work channel service (documents-detail WS-C). Inbound {service:"doc-work", action:"subscribe"|"unsubscribe", documentId | scopeId, documentGrant?}; answered with a doc-work frame {action:"subscribed"|"unsubscribed", channel}. The channels (doc-work:<documentId>, doc-work-scope:<parentId>, doc-work-scope:<orgId>:type:<type>) then carry platform-api\'s id-only doc:work_updated / doc:run_draft_updated signals.',
        tags: ['service:doc-work'],
    },
    {
        name: 'subscribe',
        namespace: WS_NAMESPACE,
        schema: baseFrameSchema('subscribe'),
        transport: 'signal',
        producer: PRODUCER,
        description: 'Generic raw-channel subscribe/unsubscribe (realtime-modules useWebSocket subscribe helpers), behind enforceChannelPermission. Refuses doc-work:* / doc-work-scope:* (use the doc-work service).',
        tags: ['service:subscribe'],
    },
    {
        name: 'room',
        namespace: WS_NAMESPACE,
        schema: baseFrameSchema('room'),
        transport: 'signal',
        producer: PRODUCER,
        description: 'Room membership service (join/leave/list rooms).',
        tags: ['service:room'],
    },
    {
        name: 'work-graph',
        namespace: WS_NAMESPACE,
        schema: baseFrameSchema('work-graph'),
        transport: 'signal',
        producer: PRODUCER,
        description: 'Work-graph snapshot and live projection subscriptions.',
        tags: ['service:work-graph'],
    },
    {
        name: 'call',
        namespace: WS_NAMESPACE,
        schema: baseFrameSchema('call'),
        transport: 'signal',
        producer: PRODUCER,
        description: 'Voice/video call signaling — ring, accept, decline, end (multi-target groups).',
        tags: ['service:call'],
    },

    // Direct wire aliases share the canonical catalog schema; no second receipt contract.
    ...['persisted', 'persistence-error', 'seeded'].map((action) => {
        const canonical = importedGatewaySignalDeclarations.find((declaration) => declaration.name === `ws.crdt.${action}`);
        return {
            name: `crdt:${action}`, namespace: WS_NAMESPACE, transport: 'signal', producer: PRODUCER,
            schema: canonical?.schema ?? baseFrameSchema(`crdt:${action}`),
            description: canonical?.description ?? 'Correlated document persistence response.',
            tags: ['service:crdt'],
        };
    }),

    // ---- CRDT family ----
    {
        name: 'crdt',
        namespace: WS_NAMESPACE,
        schema: baseFrameSchema('crdt'),
        transport: 'signal',
        producer: PRODUCER,
        description: 'CRDT lifecycle frames (subscribe/unsubscribe/error responses).',
        tags: ['service:crdt'],
    },
    {
        name: 'crdt:update',
        namespace: WS_NAMESPACE,
        schema: baseFrameSchema('crdt:update', {
            update: { type: 'string', description: 'base64-encoded Y.js update' },
        }),
        transport: 'signal',
        producer: PRODUCER,
        description: 'Y.js binary update propagated to channel subscribers (base64 over the wire).',
        tags: ['service:crdt', 'crdt:update'],
    },
    {
        name: 'crdt:snapshot',
        namespace: WS_NAMESPACE,
        schema: baseFrameSchema('crdt:snapshot', {
            snapshot: { type: 'string', description: 'base64-encoded Y.js state' },
        }),
        transport: 'signal',
        producer: PRODUCER,
        description: 'Full Y.js document snapshot sent on initial subscribe or recovery.',
        tags: ['service:crdt', 'crdt:snapshot'],
    },
    {
        name: 'crdt:awareness',
        namespace: WS_NAMESPACE,
        schema: baseFrameSchema('crdt:awareness'),
        transport: 'signal',
        producer: PRODUCER,
        description: 'Y.js awareness deltas (cursor positions, selections, user metadata).',
        tags: ['service:crdt'],
    },
    {
        name: 'crdt:doc-replaced',
        namespace: WS_NAMESPACE,
        schema: baseFrameSchema('crdt:doc-replaced'),
        transport: 'signal',
        producer: PRODUCER,
        description: 'Notifies subscribers the underlying Y.Doc was rebuilt (clear/restore flows).',
        tags: ['service:crdt'],
    },

    // ---- activity feed event frame ----
    {
        name: 'activity:event',
        namespace: WS_NAMESPACE,
        schema: baseFrameSchema('activity:event'),
        transport: 'signal',
        producer: PRODUCER,
        description: 'Real-time activity log entry pushed to a subscribed user.',
        tags: ['service:activity'],
    },

    // ---- pipeline family (gateway re-emits distributed-core BusEvents) ----
    {
        name: 'pipeline',
        namespace: WS_NAMESPACE,
        schema: baseFrameSchema('pipeline'),
        transport: 'signal',
        producer: PRODUCER,
        description: 'Pipeline lifecycle frames (subscribe ACKs, generic confirmations).',
        tags: ['service:pipeline'],
    },
    {
        name: 'pipeline:ack',
        namespace: WS_NAMESPACE,
        schema: baseFrameSchema('pipeline:ack'),
        transport: 'signal',
        producer: PRODUCER,
        description: 'Acknowledgement frame for a pipeline action (trigger/approve/cancel).',
        tags: ['service:pipeline'],
    },
    {
        name: 'pipeline:event',
        namespace: WS_NAMESPACE,
        schema: baseFrameSchema('pipeline:event', {
            eventType: { type: 'string', description: 'distributed-core BusEvent canonical name' },
            seq: { type: 'number' },
            sourceNodeId: { type: 'string' },
            // NFR #60: BusEvent id; unique across platform restarts (seq is not).
            eventId: { type: 'string' },
            // Epoch milliseconds. The bridge sends Date.now() — declaring
            // this as string made outbound validation warn on EVERY
            // pipeline:event frame (warn-only enforcement, so it never
            // failed anything; it just buried real warnings in noise).
            emittedAt: { type: 'number' },
            payload: { type: 'object', additionalProperties: true },
        }),
        transport: 'signal',
        producer: PRODUCER,
        description: 'Projection of a distributed-core PipelineModule BusEvent to channel subscribers.',
        tags: ['service:pipeline', 'pipeline:event'],
    },
    {
        name: 'pipeline:snapshot',
        namespace: WS_NAMESPACE,
        schema: baseFrameSchema('pipeline:snapshot'),
        transport: 'signal',
        producer: PRODUCER,
        description: 'Snapshot of a pipeline run state sent on initial subscribe.',
        tags: ['service:pipeline'],
    },
    {
        name: 'pipeline:history',
        namespace: WS_NAMESPACE,
        schema: baseFrameSchema('pipeline:history'),
        transport: 'signal',
        producer: PRODUCER,
        description: 'Replay of recent pipeline events for a channel.',
        tags: ['service:pipeline'],
    },

    // ---- documents presence ----
    {
        name: 'documents:presence',
        namespace: WS_NAMESPACE,
        schema: baseFrameSchema('documents:presence'),
        transport: 'signal',
        producer: PRODUCER,
        description: 'Per-document presence — who has a given document open.',
        tags: ['service:document-events'],
    },

    // ---- system error frame ----
    {
        name: 'error',
        namespace: WS_NAMESPACE,
        schema: {
            type: 'object',
            properties: {
                type: { const: 'error' },
                code: { type: 'string' },
                message: { type: 'string' },
                details: { type: 'object', additionalProperties: true },
                timestamp: { type: 'string' },
            },
            required: ['type', 'code', 'message'],
            additionalProperties: true,
        },
        transport: 'signal',
        producer: PRODUCER,
        description: 'Out-of-band error frame returned to a single client when their request fails.',
        tags: ['service:system'],
    },
];

/**
 * DOMAIN EVENTS — durable business events the gateway publishes alongside
 * the WS frames. These don't necessarily flow as WS frames to clients;
 * they flow to message-queue (durable) and optionally to Redis pub/sub
 * (signal) for downstream consumers.
 */
const DOMAIN_EVENT_DECLARATIONS: any[] = [
    {
        name: 'activity.recorded',
        namespace: 'activity',
        schema: {
            type: 'object',
            properties: {
                eventType: { type: 'string', description: 'Activity sub-type (e.g. doc.created, post.liked)' },
                detail: { type: 'object', additionalProperties: true },
                timestamp: { type: 'string', description: 'ISO-8601' },
                userId: { type: ['string', 'null'] },
                displayName: { type: 'string' },
            },
            required: ['eventType', 'timestamp'],
            additionalProperties: true,
        },
        transport: 'both',
        producer: PRODUCER,
        description:
            'User-initiated activity feed event — durable for analytics/billing/replay, '
            + 'signal for live UI updates. Routed exclusively through the event-catalog → '
            + 'message-queue (MQ Phase 1 durable persistence); platform-api activity-consumer '
            + 'drains the queue and writes DynamoDB idempotently. Inline-DDB fallback was '
            + 'removed in wave2-gw-5.',
        tags: ['service:activity', 'durable', 'phase:57'],
    },
    {
        name: 'call:reaction.recorded',
        namespace: 'call',
        schema: {
            type: 'object',
            properties: {
                reactionId: { type: 'string' },
                channel: { type: 'string', description: 'Full reaction channel, always call:-prefixed' },
                lobbyName: { type: 'string', description: 'channel with the leading "call:" prefix stripped' },
                userId: { type: ['string', 'null'] },
                displayName: { type: 'string' },
                emoji: { type: 'string' },
                effect: { type: 'string' },
                at: { type: 'string', description: 'ISO-8601' },
                orgId: { type: 'string', description: "The sender's org from its auth context (the reaction's org, not the reader's); absent for an org-less sender" },
            },
            required: ['reactionId', 'channel', 'lobbyName', 'emoji', 'at'],
            additionalProperties: true,
        },
        transport: 'durable',
        producer: PRODUCER,
        description:
            'Durable capture of an in-call emoji reaction. Published from the '
            + 'ReactionService onReaction tap (rm >= 0.24.0) ONLY for reactions on '
            + 'call:-prefixed channels; identity is stamped server-side at send time '
            + 'via identityResolver (userId null for anonymous senders). Live fan-out '
            + 'stays on the signal reaction frames — this event exists for '
            + 'analytics/retro/replay consumers.',
        tags: ['service:reaction', 'durable'],
    },
];

/**
 * IMPORTED PIPELINE DECLARATIONS — inner-event schemas pulled live from
 * `@connorhoehn/event-catalog`. These are events emitted by
 * `distributed-core` (or `platform-api` for the durable side of
 * approvals) that the gateway re-broadcasts inside its `pipeline:event`
 * frame. Declaring them here makes the gateway a *known consumer* of
 * the canonical schemas — declaration mismatches surface at boot.
 *
 * Source of truth: `event-catalog/src/declarations/pipeline*.ts`.
 * Producer on each entry is `distributed-core` (and/or `platform-api`),
 * NOT `realtime-examples` — the gateway is the carrier.
 */
const IMPORTED_PIPELINE_DECLARATIONS: any[] = importedPipelineDeclarations;

/**
 * IMPORTED GATEWAY SIGNAL DECLARATIONS — per-action granular WS frame
 * declarations pulled from `@connorhoehn/event-catalog` (wave19-b1).
 * These are the canonical 50+ per-action signal declarations (e.g.
 * `ws.chat.message`, `ws.cursor.update`, `ws.activity.event`) that live
 * in `event-catalog/src/declarations/gateway-signal.ts` as the single
 * source of truth.
 *
 * These complement WS_FRAME_DECLARATIONS (broad type-level entries like
 * `chat`, `cursor`) with granular per-action entries used for topology
 * tracing and E4 strict-mode enforcement.
 */
const IMPORTED_GATEWAY_SIGNAL_DECLARATIONS: any[] = importedGatewaySignalDeclarations;

/** Backwards-compat alias — gateway-owned categories combined. */
const GATEWAY_EVENT_DECLARATIONS: any[] = [
    ...WS_FRAME_DECLARATIONS,
    ...DOMAIN_EVENT_DECLARATIONS,
];

/**
 * Full declaration set the gateway registers on startup — gateway-owned
 * frames + domain events PLUS the imported pipeline inner-event schemas
 * PLUS the per-action gateway-signal declarations from event-catalog.
 * Iteration order is stable: gateway-local first, then imports.
 */
const ALL_DECLARATIONS: any[] = [
    ...GATEWAY_EVENT_DECLARATIONS,
    ...IMPORTED_PIPELINE_DECLARATIONS,
    ...IMPORTED_GATEWAY_SIGNAL_DECLARATIONS,
];

/**
 * Declare every gateway event (frames + domain events + imported
 * pipeline inner-events) against an event-catalog instance.
 * Intended to be called after `catalog.connect()`.
 *
 * Duplicate-declare is idempotent in the catalog (registry.set
 * overwrites), so re-running this on a hot-reloaded catalog is safe.
 *
 * @param catalog - EventCatalog-shaped instance with a `declare` method
 */
async function declareGatewayEvents(catalog: { declare: (decl: any) => Promise<unknown> }): Promise<void> {
    for (const decl of ALL_DECLARATIONS) {
        await catalog.declare(decl);
    }
}

export {
    PRODUCER,
    WS_NAMESPACE,
    WS_FRAME_DECLARATIONS,
    DOMAIN_EVENT_DECLARATIONS,
    IMPORTED_PIPELINE_DECLARATIONS,
    IMPORTED_GATEWAY_SIGNAL_DECLARATIONS,
    GATEWAY_EVENT_DECLARATIONS,
    ALL_DECLARATIONS,
    declareGatewayEvents,
};
