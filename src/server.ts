import { authorizeDocumentOperation, installDocumentGrantDeliveryGuard, authorizeDocumentTokenOperation } from './realtime-fanout/document-grant-policy';
import { applySecurityHeaders, STATIC_HTML_CSP } from './security-headers';
import { guardDocumentEvents } from './realtime-fanout/document-events-access';
import { DocumentPresenceAccess, documentOfPresenceChannel, getDocumentPresenceAccess, setDocumentPresenceAccess } from './realtime-fanout/doc-presence-access';
import { WorkNodePresenceAccess, getWorkNodePresenceAccess, setWorkNodePresenceAccess, workNodeRuleOf } from './realtime-fanout/work-node-presence-access';
// server.ts - Distributed WebSocket Gateway with Node Sharding
// v3 — gateway-side PipelineModule deleted; pipeline-relay installed (task #2200)
//
// IMPORTANT: ./tracing must be the very first import so OpenTelemetry's
// auto-instrumentation can monkey-patch http/ws/etc. before any of the
// modules below require() them. See platform-api/src/index.ts for the
// reference pattern.
// eslint-disable-next-line import/order
import './tracing';
import * as WebSocket from 'ws';
import * as redis from 'redis';
import { trackRedisPairReady } from './utils/redis-pair-health';
import * as http from 'http';
import * as crypto from 'crypto';
import * as path from 'path';
import * as fs from 'fs';
import { EventEmitter } from 'events';

// Import our distributed architecture components
// eslint-disable-next-line @typescript-eslint/no-var-requires
const NodeManager = require('./core/node-manager') as any;
// eslint-disable-next-line @typescript-eslint/no-var-requires
const MessageRouter = require('./core/message-router') as any;
// eslint-disable-next-line @typescript-eslint/no-var-requires
const Logger = require('./utils/logger') as any;
// eslint-disable-next-line @typescript-eslint/no-var-requires
const structuredLogger = require('./utils/structured-logger') as any;
// eslint-disable-next-line @typescript-eslint/no-var-requires
const MetricsCollector = require('./utils/metrics-collector') as any;
// eslint-disable-next-line @typescript-eslint/no-var-requires
const promMetrics = require('./observability/metrics') as any;
import { rejectUpgrade, resolveRejectRetryAfterSeconds } from './core/upgrade-admission';
import { handlePostmortem, _internal as postmortemInternal } from './observability/postmortem';
import { createShutdownManager, drainHttpServer, runWithRequestContext } from '@connorhoehn/service-runtime';
import { guardServiceAuthRawHttp } from './middleware/service-auth-guard';
import { matchApiRoute, dispatchApiRoute } from './realtime-fanout/api-routes';
import { handleActiveCallsRequest } from './realtime-fanout/call/resume-route';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const eventCatalogSetup = require('./observability/event-catalog-setup') as any;
import { makeHealthHandler } from '@connorhoehn/service-runtime';
import { createLivenessHandler, readEventLoopLagMs, readEventLoopLagSeconds } from './observability/liveness';
import {
    readinessVerdict,
    readinessRequiresCluster,
    formationGraceMs,
    inFormationGrace,
    ConnectionSaturationTracker,
} from './cluster/cluster-health';
import { PreSessionFrameQueue, PRE_SESSION_QUEUE_MAX } from './core/pre-session-queue';
import { AdmissionGate, verifySignature as dcVerifySignature, withSpan, PeriodicSweep, RedisPubSubManager, retryWithBackoff } from 'distributed-core';
import { attachWsHeartbeat } from 'distributed-core/transport';
// Observable byte transfer: the chassis primitive that turns a private upload
// into channel state (see distributed-core/src/content/TransferRegistry.ts).
import { TransferRegistry, mintContentKey, tenantOf, keyBelongsTo } from 'distributed-core/content';
import { DescribeTableCommand } from '@aws-sdk/client-dynamodb';
import { tableName } from './lib/ddb-table-name';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const AuthMiddleware = require('./middleware/auth-middleware') as any;
import {
    KEEPALIVE_INTERVAL_MS,
    METRICS_FLUSH_INTERVAL_MS,
    REDIS_RETRY_DELAY_MS,
    REDIS_RECONNECT_BASE_MS,
    REDIS_RECONNECT_MAX_MS,
    REACTION_MAX_HISTORY,
    MAX_CHANNEL_NAME_LENGTH,
    CURSOR_THROTTLE_INTERVAL_MS,
    CURSOR_TTL_MS,
    CURSOR_CLEANUP_INTERVAL_MS,
    CHAT_MAX_MESSAGES_PER_CHANNEL,
    CHAT_CACHE_CLEANUP_INTERVAL_MS,
    CHAT_DEFAULT_HISTORY_LIMIT,
    CHAT_JOIN_HISTORY_LIMIT,
    CHAT_MAX_MESSAGE_LENGTH,
    ACTIVITY_PUBLISH_MAX_ATTEMPTS,
    ACTIVITY_PUBLISH_BACKOFF_BASE_MS,
    MAX_WS_FRAME_BYTES,
} from './config/constants';
// hub#1496 — boot-bounded Redis reconnect strategy (see initializeRedis).
import {
    createBootBoundedReconnectStrategy,
    resolveBootConnectAttempts,
} from './utils/redis-boot-strategy';

// Realtime-fanout domain services
import { ChatService } from '@connorhoehn/realtime-modules/chat';
import {
    DynamoChatStore,
    type DynamoConversationsStore,
    type DynamoChatReadReceiptStore,
} from '@connorhoehn/realtime-modules/server/stores/dynamo';
import {
    ChannelAwareChatStore,
    parseConversationPatch,
    DdbMessageReactionsStore,
    DdbPinsStore,
    OwnershipGatedChatStore,
    MentionNotifyingChatStore,
} from './realtime-fanout/chat/adapters';
import { withMembershipAccessSignal } from './work-graph/membershipSignal';
import { DdbDmGroupStore, DmGroupDirectory, DmGroupError, dmGroupHashOf } from './realtime-fanout/chat/dm-groups';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const PresenceService = require('./realtime-fanout/presence-service') as any;
// Gateway provides the authz hook + ownership-cleanup-coordinator wiring
// (cleanupRoom is a public method the adapter layer drives on `onLost`).
import { CursorService } from '@connorhoehn/realtime-modules/cursor';
// Gateway owns the ownership-cleanup wire-up + the authorizeChannel
// hook at the wiring site below.
import { ReactionService } from '@connorhoehn/realtime-modules/reactions';
import { callReactionRecorded, reactionSender } from './call/call-reaction';
// CRDT Cut 2 / Wave 4: orchestrator now consumed from
// @connorhoehn/realtime-modules/server. Gateway retains the concrete
// DDB + Redis adapters and the authz hook.
import { CRDTService } from '@connorhoehn/realtime-modules/server';
import { isOwnershipRoutingEnabled, resolveFleetSize } from './cluster/cluster-bootstrap';
import { movedAwayHandler } from './core/moved-client';
import { setChannelTenantStore, preauthorizeTenantChannels, tenantChannelsOf } from './middleware/channel-tenant-store';
import { snapshotOwnerIsLocal } from './realtime-fanout/crdt/adapters/OwnershipGatedSnapshotStore';
import {
    DdbSnapshotStore,
    DdbMetadataStore,
    RedisHotCache,
    OwnershipGatedSnapshotStore,
    OwnershipGatedHotCache,
} from './realtime-fanout/crdt/adapters';
import { enforceChannelPermission } from './realtime-fanout/authz-interceptor';
import { getOwnershipCleanupCoordinator } from './services/ownership-cleanup-coordinator';
// Gateway retains the Redis-backed history store adapter + the
// event-catalog `activity.recorded` publish-with-retry path (both
// bound to gateway infrastructure). See
// src/realtime-fanout/activity/GatewayActivityService.ts.
import { guardChannelActions, guardCrdtChannelBinding, guardSocialService, webhookSecretMode, browserChannelDenial, guardRoomIdentity } from './realtime-fanout/raw-channel-guards';
import { RedisActivityHistoryStore } from './realtime-fanout/activity/adapters/RedisActivityHistoryStore';
import { createOnceClaimer } from './realtime-fanout/activity/pipeline-activity';
import { buildActivityService } from './realtime-fanout/activity/build-activity-service';
import { announceInsecureDevMode } from '@connorhoehn/service-runtime';
import { assertSkipAuthAllowed, resolveBindHost, skipAuthEnabled, insecureDevMode } from './middleware/skip-auth-guard';
import { scheduleTokenExpiryClose, tokenExpiryGraceMs } from './core/token-expiry';
import { placeholderEnvDenial } from './config/placeholder-env';
import { resolveOriginPolicy, corsHeadersForRequest, rejectDisallowedOriginUpgrade, clientIpOf, type OriginPolicy } from './middleware/edge-policy';
// DocumentEventsService: WS subscribe/unsubscribe surface. Persistence
// (DDB typed-document repository, wizard CRUD, validation rules, bulk
// import) stays gateway-side under the frontend + platform-api layer.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { DocumentEventsService } = require('@connorhoehn/realtime-modules/typed-documents') as {
    DocumentEventsService: new (opts: {
        messageRouter: any;
        logger: any;
        metricsCollector?: any;
        config?: { maxDocumentIdLength?: number };
    }) => any;
};

// Edge-gateway domain services (remain in src/services/)
// eslint-disable-next-line @typescript-eslint/no-var-requires
const SessionService = require('./services/session-service') as any;
// PR-W2.4 wire-up (hub#1393, ex-blocker #65) — leader-election gate factory
// for cross-node sweeper coordination. CallService.inviteSweep and
// PresenceService.cleanupStaleClients both consult these so that only the
// elected leader fires the tick in a multi-replica deploy. At N=1 the helper
// returns true unconditionally, so behaviour is preserved bit-for-bit.
import { createSweeperLeader, SWEEPER_SENTINELS, SweeperLeader } from './services/sweeper-leader';
// SocialService: WS-side subscription fan-out. The CRUD + Redis-side
// BroadcastService stay in platform-api.
import { SocialService } from '@connorhoehn/realtime-modules/social';
// CallService: options-bag constructor; prom shadow counter wiring is
// done via the `recordCallAction` callback supplied at the wiring site below.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { CallService, ambientInviteLobbiesFromEnv } = require('./realtime-fanout/call/CallService') as {
    CallService: any;
    ambientInviteLobbiesFromEnv: (env: Record<string, string | undefined>) => string[];
};
// The call ↔ conversation mapping, shared with the frontend rather than
// reimplemented here — see realtime-modules/call/lobbyChannel.
const { channelForLobby } = require('@connorhoehn/realtime-modules/call') as {
    channelForLobby: (lobby: string | null | undefined) => string | null;
};
import {
    callCardRecordingFields,
    channelForCallCard,
    fetchRecordingDecision,
} from './call/recording-decision';
import {
    callCardText,
    endedCallPatch,
    findCallCard,
    liveCallMetadata,
    makeCallCardIndex,
    missedCallMetadata,
    unionParticipants,
} from './call/call-card';
// RoomService: slug-addressed room-occupancy WS service. Separate from
// CallService — `subscribe`/`subscribe-index` surface, plus a thin
// membership-ingress hook called from CallService for `room:*` lobbies
// (see comment at the wiring site below for the bridge contract).
import { RoomService, RedisRoomStateStore } from './realtime-fanout/room';
import { NotificationService, isNotifyRoute, handleNotifyRoute, createNotificationAuthorize, createNotificationAdmit } from './realtime-fanout/notification';
import { SubscribeService } from './realtime-fanout/subscribe-service';
import { DocWorkService } from './realtime-fanout/doc-work-service';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const PipelineService = require('./services/pipeline-service') as any;
import { PipelineBridge } from './pipeline-bridge/pipeline-bridge';
import { startEventBusSubscriber } from './pipeline-bridge/event-bus-subscriber';
import { startProjectionChangedConsumer } from './work-graph/projectionChangedConsumer';
import { startMqClusterFanout } from './pipeline-bridge/mq-cluster-fanout';
import { wirePlatformApiPipelineClient } from './pipeline-bridge/platform-api-pipeline-client';
// FileUploadService: gateway-native file-upload lifecycle (closes the
// long-beta useFileUpload hook gap). WS verbs + a browser-facing
// PUT/GET /api/uploads/:id HTTP surface streaming to a filesystem blob
// dir (no cloud SDK) with DDB `file-uploads` metadata. See
// src/realtime-fanout/fileupload/.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const {
    FileUploadService,
    FileUploadMetadataRepository,
    TenantScopedBlobStore,
    matchUploadRoute,
    handleUploadPut,
    handleUploadGet,
} = require('./realtime-fanout/fileupload') as typeof import('./realtime-fanout/fileupload');

// Utilities
import { createDynamoClient } from './utils/dynamo-client';
import { createProcessErrorGuard } from './utils/process-error-guard';
import { respondStoreFailure } from './utils/http-dependency-failure';
import { assertRequiredInProd } from 'distributed-core';
import { createIdempotencyCache } from './services/idempotency-cache';
import { GatewayControlPlane } from './control-plane/control-plane-subscriber';
import { InMemoryFeatureFlagStore } from './feature-flags/InMemoryFeatureFlagStore';
import { CapabilityService } from './realtime-fanout/capability-service';
import {
    PlatformWorkGraphClient,
    PubSubProjectionChanges,
    WORK_GRAPH_PROJECTION_CHANGED_TOPIC,
    PubSubAccessChanges,
    WorkGraphCursorCodec,
    WorkGraphSubscriptionService,
} from './work-graph';
import { GatewayWorkGraphSourcePublisher } from './work-graph/sourcePublisher';
import {
    createDocumentReferenceResolver,
    GatewayWorkGraphSourceHooks,
    type GatewayWorkGraphIdentity,
} from './work-graph/sourceHooks';
import { DdbWorkGraphSourceOutbox } from './work-graph/sourceOutbox';
import { createBackoffTick } from './work-graph/backoffTick';
import { OutboxDrainLease, createChatTableLeaseStore } from './work-graph/outboxDrainLease';

// Middleware
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { resolveReconnection, refuseRestoreOverLiveSocket, restoreSubscriptions, offersSessionResume, parseResumeFrame, SESSION_RESUME_PROTOCOL } = require('./middleware/reconnection-handler') as any;
/** How long a connection that announced a resume frame waits for it (package 17). */
const RESUME_FRAME_TIMEOUT_MS = (() => {
    const n = parseInt(process.env.WSG_RESUME_FRAME_TIMEOUT_MS || '', 10);
    return Number.isFinite(n) && n > 0 ? n : 2000;
})();

// Configuration
const config = {
    redis: {
        host: process.env.REDIS_ENDPOINT || 'redis',
        port: process.env.REDIS_PORT || 6379,
        url: `redis://${process.env.REDIS_ENDPOINT || 'redis'}:${process.env.REDIS_PORT || 6379}`,
    },
    server: {
        port: process.env.PORT || 8080,
        enabledServices: (process.env.ENABLED_SERVICES || 'chat,presence,cursor,reaction,crdt,subscribe').split(','),
    },
};

class DistributedWebSocketServer {
    logger: any;
    nodeManager: any;
    messageRouter: any;
    sessionService: any;
    services: Map<string, any>;
    authMiddleware: any;
    metricsCollector: any;
    metricsInterval: PeriodicSweep | null;
    redisPublisher: any;
    redisSubscriber: any;
    redisConnected: boolean;
    httpServer: any;
    wss: any;
    connections: Map<string, any>;
    _metrics: any;
    connectionsByIp: Map<string, number>;
    totalConnections: number;
    MAX_CONNECTIONS_PER_IP: number;
    MAX_TOTAL_CONNECTIONS: number;
    REJECT_RETRY_AFTER_SECONDS: number;
    originPolicy: OriginPolicy;
    dynamoClient: any;
    pipelineEventSource: any;
    pipelineBridge: any;
    _pipelineRunMetaKv: any = null;
    _pipelineRelayStop: any;
    _captionRelayStop: any;
    _pipelineEventBusSubscriber: any;
    _pipelineMqFanout: { stop(): void } | null = null;
    _eventCatalog: any;
    _eventCatalogShutdown: any;
    _healthHandler: any;
    // EKS finding #3 — process-only /livez handler (see
    // src/observability/liveness.ts). Lazily built like _healthHandler.
    _livenessHandler: ((req: any, res: any) => void) | null;
    _idempotencyCache: ReturnType<typeof createIdempotencyCache> | null;
    // F18(b): the Phase 52 audit log, built in initializeServices() —
    // stashed here (same pattern as _fileUploadRouteDeps below) so
    // setupHttpServer's request closure (built in the constructor, before
    // initializeServices ever runs) can read it at request time instead of
    // closing over a same-method local that's out of scope there.
    _auditLog: import('./services/audit-log').AuditLog | null;
    // File-upload HTTP-route deps (blob store + DDB metadata repo + cap),
    // populated in initializeServices() so setupHttpServer's PUT/GET
    // /api/uploads/:id handlers share the same backends as the WS service.
    _fileUploadRouteDeps: import('./realtime-fanout/fileupload').UploadRouteDeps | null;
    _transferRegistry: TransferRegistry | null;
    _featureFlags: InMemoryFeatureFlagStore;
    // Live-update push wiring for useCapability / useFeatureFlag — broadcasts
    // capability:updated + feature-flag:updated frames to all connected clients.
    _capabilityService: CapabilityService | null;
    pubSub: RedisPubSubManager | null;
    // DC v0.36.0: operator-to-fleet config push subscriber.
    _controlPlane: GatewayControlPlane | null;
    // Per-channel ChatStore router — allows operator-supplied tableName from
    // ChatRoom CRDs to override the global DYNAMODB_CHAT_TABLE default.
    _channelAwareChatStore: ChannelAwareChatStore | null;
    _conversationsStore: DynamoConversationsStore | null;
    /** Members of hashed group DMs (`chat:dmg:`), for realtime-modules' resolveDmGroupMembers. */
    _dmGroups: DmGroupDirectory | null = null;

    /**
     * A card the SERVER posted into a DM (a call card, a document card) is
     * conversation traffic like any message: it goes into the conversations
     * index for the DM's members. `postSystemMessage` has no index hook (only
     * a person's send reaches `onDmMessage`), so a DM whose only message was
     * a call card had no row, and it dropped out of the rail the moment you
     * opened another conversation (shelf audit C5). Channels are indexed from
     * their sends and are not touched here. Fire-and-forget: a card is never
     * held back by the index.
     */
    _indexSystemMessage(channel: string, posted: any): void {
        if (!this._conversationsStore) return;
        void this._conversationsStore.recordSystemMessage(channel, posted).catch(() => { /* logged inside */ });
    }

    /**
     * One chat notification per recipient other than the sender — the shape
     * MessagesPage's unread counting reads (`type: 'chat'`, `channel`).
     *
     * Anyone who has muted the channel is skipped. The lookup is one
     * batched read of the conversations index and is best-effort: if it
     * fails, everyone is notified, because a stray notification is a far
     * smaller harm than a message nobody hears about. Fire-and-forget by
     * contract — the send path must never wait on, or fail for, a
     * notification.
     */
    _notifyChatMembers(info: { channel: string; members: string[]; message: any }, failLabel: string): void {
        const sender = info.message?.userId as string | undefined;
        const senderName = (info.message?.metadata as any)?.displayName ?? sender ?? 'Someone';
        const preview = String(info.message?.message ?? '').slice(0, 120);
        const notificationService: any = this.services?.get?.('notification');
        if (!notificationService?.notifyUser) return;
        const recipients = info.members.filter((m) => m && m !== sender);
        if (recipients.length === 0) return;
        void (async () => {
            let muted = new Set<string>();
            try {
                muted = (await this._conversationsStore?.mutedMembers(info.channel, recipients)) ?? new Set<string>();
            } catch (err: any) {
                this.logger.warn('chat mute lookup failed', { channel: info.channel, error: err?.message });
            }
            for (const member of recipients) {
                if (muted.has(member)) continue;
                void Promise.resolve(notificationService.notifyUser(member, {
                    type: 'chat',
                    title: senderName,
                    body: preview,
                    channel: info.channel,
                    payload: { fromUserId: sender ?? null, channel: info.channel },
                })).catch((err: any) => {
                    this.logger.warn(failLabel, { member, error: err?.message });
                });
            }
        })();
    }
    // Durable reactions on messages + the channel pin index. Both are chat
    // state that outlives the connection that set it; both are read back by
    // HTTP routes as well as by the reaction service's replay-on-subscribe.
    _messageReactionsStore: DdbMessageReactionsStore | null;
    _pinsStore: DdbPinsStore | null;
    // Read receipts: one cursor per (channel, person). Same reasoning as the
    // two above — state that outlives the connection that wrote it.
    _readReceiptsStore: DynamoChatReadReceiptStore | null;
    // PR-W2.2: late-bound RoomOwnershipService handle. The CRDT snapshot
    // gate consults this via a closure; it stays null until the singleton
    // resolves in `_attachPeerMessagingWhenReady`, at which point all
    // subsequent gate checks see an enabled service. A null ref means
    // "fail-OPEN — write proceeds" which matches the single-node /
    // pre-bootstrap contract.
    _roomOwnershipSvcRef: { current: any | null };
    // PR-W2.4 wire-up (hub#1393, ex-blocker #65) — late-bound sweeper-leader
    // handles. Same lifecycle shape as `_roomOwnershipSvcRef`: stay null until
    // `_attachPeerMessagingWhenReady` resolves the RoomOwnershipService, then
    // get populated and `.claim()`-ed fire-and-forget. CallService /
    // PresenceService capture closures over these refs at construction time
    // (`() => this._sweeperLeaders.call?.isLeader() ?? true`), so the gate
    // self-arms once the ownership service is up without any setter on either
    // service. Null ref = "this node sweeps" = pre-PR / N=1 behaviour.
    _sweeperLeaders: { call: SweeperLeader | null; presence: SweeperLeader | null };
    // F21 — the OwnershipCleanupCoordinator singleton, once `.start()`ed
    // from `_attachPeerMessagingWhenReady()` below. Stashed here purely so
    // `shutdown()` can `.stop()` it symmetrically; `getOwnershipCleanupCoordinator()`
    // remains the source of truth (this is just a convenience handle).
    _ownershipCleanupCoordinator: any | null = null;
    // wave20-d2: AdmissionGate backpressure — limits concurrent in-flight
    // WS upgrade + auth operations so a thundering-herd storm of new
    // connections cannot saturate the server before it can respond.
    _livenessInterval: any = null;
    _connectionGate: AdmissionGate;
    // EKS finding #18 — connection-saturation readiness tier. Stateful
    // hysteresis machine consulted by the readiness-probe check: when the live
    // connection count crosses the high-watermark the pod marks itself NotReady
    // (sheds NEW connections via Service-endpoint removal) while still serving
    // established sockets; it returns to Ready only after dropping below the
    // low-watermark. This is the cascade-breaker for load-blind k8s LB.
    _connSaturationTracker: ConnectionSaturationTracker;

    constructor() {
        this.logger = new Logger('WebSocketServer');
        this.nodeManager = null;
        this.messageRouter = null;
        this.sessionService = null;
        this.services = new Map();
        // PR-W2.2: ref holder so the CRDT snapshot gate (constructed when the
        // CRDTService is wired below) can read the singleton lazily once the
        // ownership service finishes bootstrapping in the background.
        this._roomOwnershipSvcRef = { current: null };
        // PR-W2.4 wire-up (hub#1393): late-bound sweeper-leader refs. Same
        // pattern — closures captured at service-construction time consult
        // these on every sweeper tick, and `_attachPeerMessagingWhenReady`
        // populates them once the RoomOwnershipService resolves.
        this._sweeperLeaders = { call: null, presence: null };

        // A Helm overlay's `REPLACE_ME` placeholder that was never filled in
        // stops the gateway here, naming the variable, before it can fail
        // quietly as a wrong audience or an empty origin allowlist.
        const placeholderDenial = placeholderEnvDenial(process.env);
        if (placeholderDenial) {
            this.logger.error(placeholderDenial);
            throw new Error(placeholderDenial);
        }

        // Validate required environment variables for authentication
        if (!process.env.COGNITO_REGION || !process.env.COGNITO_USER_POOL_ID) {
            this.logger.error('Missing required environment variables: COGNITO_REGION and COGNITO_USER_POOL_ID');
            process.exit(1);
        }

        // Initialize authentication middleware
        this.authMiddleware = new AuthMiddleware(this.logger);

        // Initialize metrics collector
        this.metricsCollector = new MetricsCollector(this.logger);
        this.metricsInterval = null;

        // Redis clients
        this.redisPublisher = null;
        this.redisSubscriber = null;
        this.redisConnected = false;
        // F18(c): hoisted here (in-memory-backed to start) instead of being
        // left null until initializeRedis() succeeds. Previously the dispatch
        // handler built a fresh `createIdempotencyCache(null)` per request
        // whenever this stayed null, so a down Redis meant every request got
        // its own empty cache and idempotency deduping silently never
        // happened. initializeRedis() below still swaps this for the
        // Redis-backed cache once the publisher connects.
        this._idempotencyCache = createIdempotencyCache(null);
        this._auditLog = null; // built in initializeServices()
        this._livenessHandler = null; // built on first /livez probe
        this._featureFlags = new InMemoryFeatureFlagStore();
        // Seed initial flags from FEATURE_FLAGS_JSON env if provided.
        if (process.env.FEATURE_FLAGS_JSON) {
            try {
                const seed = JSON.parse(process.env.FEATURE_FLAGS_JSON);
                for (const [name, evaluation] of Object.entries(seed)) {
                    this._featureFlags.set(name, evaluation as any);
                }
            } catch (err: any) {
                // Malformed JSON in FEATURE_FLAGS_JSON — log and continue with
                // an empty store so the route stays available.
                this.logger?.warn('[server] FEATURE_FLAGS_JSON parse failed — starting with empty store', {
                    error: err && err.message,
                });
            }
        }
        this.pubSub = null;
        this._capabilityService = null; // wired in initialize() once messageRouter is ready
        this._controlPlane = null; // DC v0.36.0: started in initialize() after pubSub is ready
        this._channelAwareChatStore = null; // initialized in _initializeServices when chat is enabled
        this._conversationsStore = null;     // initialized alongside the chat service
        this._messageReactionsStore = null;  // initialized alongside the chat service
        this._pinsStore = null;              // initialized alongside the chat service
        this._readReceiptsStore = null;      // initialized alongside the chat service

        // HTTP server and WebSocket server
        this.httpServer = null;
        this.wss = null;

        // Connection tracking
        this.connections = new Map(); // clientId -> { ws, metadata }

        // Observability counters
        this._metrics = {
            peakConnections: 0,
            messagesReceived: 0,
            messagesSent: 0,
            messageErrors: 0,
            startTime: Date.now(),
        };

        // Connection limits (configurable via environment variables)
        this.connectionsByIp = new Map(); // IP -> count
        this.totalConnections = 0;
        this.MAX_CONNECTIONS_PER_IP = parseInt(process.env.MAX_CONNECTIONS_PER_IP || '100', 10);
        // EKS finding #18 (cross-ref #12/#16): the connection count is the WRONG
        // primary saturation proxy. Finding #12 measured the real per-pod wall at
        // ~60-70 clients/half-core (≈130 for a full-core pod), and finding #16
        // showed /livez itself times out once the event loop is starved — the loop
        // collapses LONG before any large connection count is reached. The old
        // 4000 default (and the original 10000 before it) therefore fired the
        // hard cap / saturation tier ~25x too late.
        //
        // The PRIMARY saturation signal is now EVENT-LOOP LAG (see
        // ConnectionSaturationTracker's lag arm + WSG_READINESS_LAG_SHED_MS), which
        // sheds NEW connections when the pod is actually CPU-bound. This count cap
        // is demoted to a conservative BACKSTOP: 1000 ≈ a comfortable headroom over
        // the ~130 full-core measured ceiling without ever being the thing that
        // saves a drowning pod (lag does that first). Operators with bigger pods
        // raise it via MAX_TOTAL_CONNECTIONS; lag shedding still protects them.
        this.MAX_TOTAL_CONNECTIONS = parseInt(process.env.MAX_TOTAL_CONNECTIONS || '1000', 10);
        // B3: Retry-After hint (seconds) sent on capacity-refused upgrades.
        this.REJECT_RETRY_AFTER_SECONDS = resolveRejectRetryAfterSeconds();

        // Package 17: the browser-origin allowlist, enforced on the websocket
        // upgrade and on every CORS response (src/middleware/edge-policy.ts).
        // ALLOWED_ORIGINS unset admits no browser origin, except localhost in
        // INSECURE_DEV_MODE; it used to default to `*` and was never checked.
        this.originPolicy = resolveOriginPolicy(process.env);

        // wave20-d2: admission gate — cap the number of concurrent in-flight
        // upgrade requests being authenticated. After authentication succeeds
        // the slot is released and the connection is tracked by totalConnections.
        // Default 200 concurrent handshakes; override with WS_MAX_CONCURRENT_HANDSHAKES.
        this._connectionGate = new AdmissionGate({
            maxConcurrent: parseInt(process.env.WS_MAX_CONCURRENT_HANDSHAKES ?? '200', 10),
        });

        // EKS finding #18 — connection-saturation readiness hysteresis machine.
        // Watermarks default to 85%/70% of MAX_TOTAL_CONNECTIONS, overridable via
        // WSG_READINESS_CONN_HIGH_PCT / WSG_READINESS_CONN_LOW_PCT.
        this._connSaturationTracker = new ConnectionSaturationTracker();

        this.setupHttpServer();
    }

    async initialize(): Promise<void> {
        this.logger.info('Initializing Distributed WebSocket Server...');

        // Initialize Redis connections
        await this.initializeRedis();

        // Phase 53 — assert Redis is reachable when running in production.
        // In prod (NODE_ENV=production OR REDIS_REQUIRED=true) this PINGs
        // the publisher and exits the process if the ping fails or times
        // out within 5s — masking outages with "standalone mode" hid real
        // problems for too long. Dev/test continues to allow standalone.
        //
        // DC v0.21.0 generalised the gateway's local helper into
        // `assertRequiredInProd(probe, opts)`. We adapt the redis client to
        // the `StartupProbe<string>` shape inline (`ping()` returns 'PONG').
        // The `REDIS_REQUIRED` env-var semantics are preserved verbatim.
        await assertRequiredInProd(
            this.redisPublisher
                ? { name: 'redis', ping: () => this.redisPublisher.ping() }
                : null,
            {
                requiredEnvVar: 'REDIS_REQUIRED',
                logger: this.logger,
                env: process.env,
                timeoutMs: 5000,
            },
        );

        // Package 17 — SKIP_AUTH accepts ?userId=X off the URL and makes every
        // socket an admin. It is refused unless INSECURE_DEV_MODE=true and the
        // server listens on loopback, whatever NODE_ENV says. AuthMiddleware
        // (built in the constructor) already threw on a refused config; this
        // re-check keeps the rule next to the other startup gates.
        assertSkipAuthAllowed(process.env);
        announceInsecureDevMode(process.env, (line: string) => this.logger.warn(line));

        this.nodeManager = new NodeManager(this.redisPublisher, this.logger);
        await this.nodeManager.registerNode();

        // Create RedisPubSubManager for message-router pub/sub abstraction.
        // Uses channelPrefix:'' to preserve existing Redis channel naming
        // (websocket:direct:*, websocket:broadcast:all, websocket:route:*)
        // so the lambda message-review-handler publishing raw Redis channels
        // continues to interoperate.
        if (this.redisPublisher) {
            this.pubSub = new RedisPubSubManager({
                localNodeId: this.nodeManager.nodeId,
                url: config.redis.url,
                channelPrefix: '',
            });
            await this.pubSub.start();
            this.logger.info('RedisPubSubManager started');
        }

        // Initialize session service first (MessageRouter needs it)
        this.sessionService = new SessionService(
            this.redisPublisher,
            this.logger,
            null  // Will set messageRouter reference after creation
        );

        // Initialize message router with session service.
        // audit #15: channel sequences and rate limits are shared through
        // Redis (`INCR channel:seq:<channel>`) at N>=2 gateway processes. WSG_CLUSTER_SIZE counts the nodes
        // inside this process and is 1 on every pod of a fleet, so the fleet
        // size (WSG_EXPECTED_CLUSTER_SIZE) counts as well; the router also
        // counts peers it sees alive. One process keeps the in-memory path.
        const _routerClusterSize = resolveFleetSize();
        this.messageRouter = new MessageRouter(
            this.nodeManager,
            this.redisPublisher,
            this.redisSubscriber,
            this.logger,
            this.sessionService,
            this.pubSub,
            { clusterSize: _routerClusterSize },
        );

        // Rooms and DMs have one tenant across all nodes and restarts.
        setChannelTenantStore(this.redisPublisher, this.logger);

        // Set messageRouter reference in session service for Redis health check
        this.sessionService.messageRouter = this.messageRouter;

        this.logger.info('✅ Session service initialized');

        // Live-update push wiring for useCapability / useFeatureFlag. Created
        // unconditionally (independent of Redis) so feature-flag:updated frames
        // broadcast even in Redis-free dev mode. capability:updated frames are
        // emitted via the control-plane subscriber's onCapabilityChange hook
        // wired below.
        this._capabilityService = new CapabilityService({
            messageRouter: this.messageRouter,
            featureFlags: this._featureFlags,
            logger: this.logger,
        });
        this._capabilityService.start();

        // DC v0.36.0: start ControlPlaneChannel subscriber after pubSub + messageRouter are ready.
        // Non-fatal if pubSub is unavailable (Redis-free dev mode).
        if (this.pubSub) {
            try {
                // Lazy proxy so the control-plane can be started before
                // initializeServices() sets this._channelAwareChatStore.
                // The proxy forwards to the real store once it's available.
                const self = this;
                const chatStoreProxy = {
                    registerChannelTable(channel: string, tableNameArg: string): void {
                        self._channelAwareChatStore?.registerChannelTable(channel, tableNameArg);
                    },
                    unregisterChannel(channel: string): void {
                        self._channelAwareChatStore?.unregisterChannel(channel);
                    },
                };
                this._controlPlane = new GatewayControlPlane({
                    pubSub: this.pubSub,
                    redisClient: this.redisPublisher,
                    nodeId: this.nodeManager.nodeId,
                    messageRouter: this.messageRouter,
                    logger: this.logger,
                    chatStore: chatStoreProxy,
                    // Broadcast capability:updated to all clients when a CRD
                    // registers/updates a channel capability.
                    onCapabilityChange: (change) => self._capabilityService?.emitCapabilityChange(change),
                });
                await this._controlPlane.start();
                this.logger.info('✅ GatewayControlPlane started');
            } catch (err: any) {
                this.logger.warn('[control-plane] startup error (non-fatal)', { error: err && err.message });
                this._controlPlane = null;
            }
        }

        this._attachPeerMessagingWhenReady();
        this._attachPresenceRegistryWhenReady();

        // Initialize services
        await this.initializeServices();

        // Phase 56.5: stand up EventCatalog and declare gateway WS frames.
        try {
            const { catalog, shutdown } = await eventCatalogSetup.start({
                redisUrl: eventCatalogSetup.resolveRedisUrl(process.env),
                registryUrl: process.env.EVENT_CATALOG_URL || undefined,
                messageQueueUrl: process.env.MESSAGE_QUEUE_URL || undefined,
                logger: this.logger,
            });
            this._eventCatalog = catalog;
            this._eventCatalogShutdown = shutdown;

            if (catalog) {
                const activityService = this.services.get('activity');
                if (activityService && typeof activityService.setEventCatalog === 'function') {
                    activityService.setEventCatalog(catalog);
                }
                if (this.messageRouter && typeof this.messageRouter.attachEventCatalog === 'function') {
                    this.messageRouter.attachEventCatalog(catalog);
                }
            }
        } catch (err: any) {
            this.logger.warn('[event-catalog] startup error (non-fatal)', { error: err && err.message });
        }

        // Setup WebSocket server
        this.setupWebSocketServer();

        // Start metrics emission
        this.metricsInterval = new PeriodicSweep({
            intervalMs: METRICS_FLUSH_INTERVAL_MS,
            fn: () => {
                this.metricsCollector.flush();
                this.logger.info('Metrics emitted to CloudWatch', this.metricsCollector.getMetricsSummary());
            },
        });
        this.metricsInterval.start();

        // Add cleanup handler to node manager
        this.nodeManager.addShutdownHandler(() => this.cleanup());

        this.logger.info('Server initialized', { nodeId: this.nodeManager.nodeId });
    }

    async initializeRedis(retries: number = 3): Promise<boolean> {
        this.logger.info('Attempting to connect to Redis', { redisUrl: config.redis.url, attempt: 4 - retries });

        // hub#1496 — bound INITIAL connect attempts. node-redis consults
        // reconnectStrategy on first-connect failures too; an
        // always-return-a-number strategy made connect() retry forever, so
        // this method never threw and the standalone-mode fallback below was
        // unreachable (~70s+ boot hang when Redis was down). The bounded
        // strategy returns an Error after REDIS_BOOT_CONNECT_ATTEMPTS
        // (default 3) socket attempts UNTIL the first successful connect
        // (markConnected below), then reverts to the pre-existing infinite
        // capped backoff — a transient Redis blip post-boot keeps
        // reconnecting forever and never kills the process.
        const bootAttempts = resolveBootConnectAttempts();
        const publisherBootStrategy = createBootBoundedReconnectStrategy({
            bootAttempts,
            baseMs: REDIS_RECONNECT_BASE_MS,
            maxMs: REDIS_RECONNECT_MAX_MS,
            label: 'publisher',
        });
        const subscriberBootStrategy = createBootBoundedReconnectStrategy({
            bootAttempts,
            baseMs: REDIS_RECONNECT_BASE_MS,
            maxMs: REDIS_RECONNECT_MAX_MS,
            label: 'subscriber',
        });

        try {
            this.redisPublisher = redis.createClient({
                url: config.redis.url,
                socket: {
                    reconnectStrategy: publisherBootStrategy.reconnectStrategy,
                },
            });

            this.redisSubscriber = redis.createClient({
                url: config.redis.url,
                socket: {
                    reconnectStrategy: subscriberBootStrategy.reconnectStrategy,
                },
            });

            // Add error handlers
            this.redisPublisher.on('error', (err: any) => {
                this.logger.error('Redis Publisher Error:', err.message);
                this.redisConnected = false;
            });

            this.redisSubscriber.on('error', (err: any) => {
                this.logger.error('Redis Subscriber Error:', err.message);
                this.redisConnected = false;
            });

            this.redisPublisher.on('connect', () => {
                this.logger.info('Redis Publisher connected');
            });

            this.redisSubscriber.on('connect', () => {
                this.logger.info('Redis Subscriber connected');
            });

            // Connected = BOTH clients ready, re-derived on every change
            // (a subscriber reconnecting after the publisher used to leave
            // this false for good; see utils/redis-pair-health.ts).
            trackRedisPairReady(this.redisPublisher, this.redisSubscriber, (ready) => {
                if (ready && !this.redisConnected) this.logger.info('Redis publisher + subscriber ready');
                this.redisConnected = ready;
            });

            await this.redisPublisher.connect();
            publisherBootStrategy.markConnected();
            await this.redisSubscriber.connect();
            subscriberBootStrategy.markConnected();

            this.logger.info('Connected to Redis', { redisUrl: config.redis.url });
            this.redisConnected = true;
            // Build the idempotency cache backed by the live Redis publisher.
            // Falls back to InMemoryIdempotencyCache when publisher is null.
            this._idempotencyCache = createIdempotencyCache(this.redisPublisher);
            // Shape-2 race fix (2026-06-11): prime the room-ownership singleton
            // the moment Redis is live so its one-shot cluster bootstrap is
            // GUARANTEED to carry a redisClient. Lazy call sites (message-router
            // sentinel, cleanup-coordinator fallback) could previously win the
            // race without one, silently disabling the RedisPeerRegister —
            // zero seeds, zero gossip, split-brain on every pod. Fire-and-forget:
            // bootstrapGatewayCluster itself no-ops when the feature is off.
            try {
                // eslint-disable-next-line global-require
                const { getRoomOwnershipService } = require('./services/room-ownership-service');
                void getRoomOwnershipService({
                    logger: this.logger,
                    bootstrapOptions: { redisClient: this.redisPublisher },
                });
            } catch (_e) { /* never block redis init on ownership scaffolding */ }
            return true;
        } catch (error: any) {
            this.logger.error('❌ Redis connection error:', error.message);

            // hub#1496 — connect() can now actually reject (bounded boot
            // strategy), leaving abandoned client objects behind. Tear them
            // down defensively so retries don't leak sockets/handles.
            for (const client of [this.redisPublisher, this.redisSubscriber]) {
                try {
                    if (client && typeof client.destroy === 'function') client.destroy();
                } catch (_destroyErr) { /* already closed */ }
            }

            if (retries > 0) {
                this.logger.info('Retrying Redis connection in 2 seconds', { retriesRemaining: retries });
                await new Promise((resolve) => setTimeout(resolve, REDIS_RETRY_DELAY_MS));
                return this.initializeRedis(retries - 1);
            } else {
                this.logger.warn('🔄 Max retries reached. Running in standalone mode');
                this.redisPublisher = null;
                this.redisSubscriber = null;
                this.redisConnected = false;
                return false;
            }
        }
    }

    /**
     * NFR #141/#142/#140: the run → owner map goes to the cache Redis
     * (REDIS_CACHE_URL, else the main Redis) so every replica — one that
     * booted mid-run included — routes a run's viewer and approval copies,
     * and `pipeline:run:<id>` subscribes are authorized (owner, a reader of
     * the run's document via platform-api, an observer).
     */
    _wirePipelineRunAccess(pipelineService: any, bridge: any): void {
        // eslint-disable-next-line global-require, @typescript-eslint/no-var-requires
        const { RunMetaStore, RunChannelAuthorizer, setRunChannelAuthorizer } = require('./pipeline-bridge/run-access') as typeof import('./pipeline-bridge/run-access');
        const url = (process.env.REDIS_CACHE_URL || process.env.REDIS_URL || '').trim();
        let kv: any = null;
        if (url && process.env.PIPELINE_RUN_META_REDIS !== 'false') {
            try {
                kv = redis.createClient({
                    url,
                    socket: { reconnectStrategy: (retries: number) => Math.min(250 * 2 ** retries, 10_000) },
                });
                let lastWarn = 0;
                kv.on('error', (err: Error) => {
                    if (Date.now() - lastWarn < 30_000) return;
                    lastWarn = Date.now();
                    this.logger.warn('[pipeline] run-meta cache Redis error; owners read as local-only', { error: err.message });
                });
                kv.connect().catch((err: Error) => {
                    this.logger.warn('[pipeline] run-meta cache Redis connect failed', { error: err.message });
                });
                this._pipelineRunMetaKv = kv;
            } catch (err: any) {
                this.logger.warn('[pipeline] run-meta cache Redis unavailable', { error: err?.message });
                kv = null;
            }
        }
        const store = new RunMetaStore(kv);
        bridge.runMeta = store;
        // NFR #29: the latest deck-revise event per document, served to a
        // subscribe that lands mid-revise; shares the same cache Redis.
        // eslint-disable-next-line global-require, @typescript-eslint/no-var-requires
        const { DeckReviseLastEventStore } = require('./pipeline-bridge/deck-revise-replay') as typeof import('./pipeline-bridge/deck-revise-replay');
        const deckReviseLast = new DeckReviseLastEventStore(kv);
        bridge.deckReviseLast = deckReviseLast;
        pipelineService.deckReviseLast = deckReviseLast;
        // NFR #14: the work-graph run ledger (trigger identity + declared
        // outputs, for revision lineage) shares the same cache Redis.
        const workGraphHooks = this.services.get('work-graph-source-hooks') as GatewayWorkGraphSourceHooks | undefined;
        if (workGraphHooks) {
            workGraphHooks.pipelineRuns.attachShared(kv);
            workGraphHooks.pipelineRuns.onResolution = (result) => promMetrics.recordRunLedgerResolution?.(result);
        }
        const module = pipelineService.pipelineModule;
        const platform = module && typeof module.authorizeRunAccess === 'function'
            ? { authorize: (body: any) => module.authorizeRunAccess(body) }
            : null;
        const authorizer = new RunChannelAuthorizer(store, platform, kv);
        pipelineService.runAccess = authorizer;
        setRunChannelAuthorizer(authorizer);
        // NFR #7: the same platform question decides who may see a document's
        // presence roster (`doc:<id>`); same cache Redis for the decisions.
        if (platform) setDocumentPresenceAccess(new DocumentPresenceAccess(platform, kv));
        // NFR #153: a work-graph node's roster — the rule its channel names
        // (document:read, the run rule above, or the work-graph grant, which
        // the work graph attaches when it is wired).
        const nodeAccess = new WorkNodePresenceAccess({
            documents: getDocumentPresenceAccess,
            runs: () => authorizer,
            graph: getWorkNodePresenceAccess()?.deps.graph ?? null,
        });
        setWorkNodePresenceAccess(nodeAccess);
        this.logger.info(`✅ Pipeline run access wired (owner map + work-graph run ledger: ${kv ? 'cache Redis' : 'local'}; document readers: ${platform ? 'platform-api' : 'none'})`);
    }

    async initializeServices(): Promise<void> {
        this.logger.info('Initializing services', { services: config.server.enabledServices });

        // Create shared DynamoDB client for all services
        this.dynamoClient = createDynamoClient();

        if (config.server.enabledServices.includes('chat')) {
            // Gateway wires three concerns at the adapter layer:
            //   1. Persistence — realtime-modules' DynamoChatStore (rm >= 0.99.0,
            //      extracted from this gateway's own repositories, same four
            //      tables, keys, item shapes and 90d TTL; its parity test
            //      replays this app's commands). Messages go through the
            //      app's decorators below (per-channel tables, @-mentions,
            //      the ownership gate); conversations, members and reads are
            //      the store's own.
            //   2. authz — enforceChannelPermission interceptor (handles
            //      userContext + checkChannelPermission + rich AUTHZ_CHANNEL_DENIED
            //      error frames via the service's own sendError).
            //   3. ownership-cleanup-coordinator — cache-eviction registered as
            //      the onLost handler so per-channel LRU caches are flushed when
            //      this node loses room ownership. Persisted messages in DDB are
            //      untouched and lazily rehydrate on the next handleGetHistory.
            //      onGained is a no-op (chat does not pre-warm).
            const chatTableName = tableName(process.env.DYNAMODB_CHAT_TABLE || 'chat-messages');
            // Names are resolved here (DDB_TABLE_PREFIX included), so no
            // tablePrefix is passed.
            const chatTables = new DynamoChatStore({
                client: this.dynamoClient,
                tables: {
                    messages: chatTableName,
                    conversations: tableName(process.env.DYNAMODB_CHAT_CONVERSATIONS_TABLE || 'chat-conversations'),
                    members: tableName(process.env.DYNAMODB_CHAT_MEMBERS_TABLE || 'chat-members'),
                    reads: tableName(process.env.DYNAMODB_CHAT_READS_TABLE || 'chat-reads'),
                },
                logger: this.logger,
            });
            // ChannelAwareChatStore routes per-channel writes to the DDB table
            // specified in the ChatRoom CRD (spec.persistence.tableName). Falls
            // back to the global DYNAMODB_CHAT_TABLE for channels without a CR.
            // The reference is kept on this._channelAwareChatStore so the
            // control-plane subscriber can call registerChannelTable() when a
            // ChatRoom config arrives.
            const channelAwareChatStore = new ChannelAwareChatStore({
                ddbClient: this.dynamoClient,
                defaultTableName: chatTableName,
                logger: this.logger,
            });
            this._channelAwareChatStore = channelAwareChatStore;
            // Conversations index — maintained by chatOptions()' hooks below,
            // read by GET /api/chat/conversations.
            this._conversationsStore = chatTables.conversations;
            // Hashed group DMs (`chat:dmg:<hash>`): realtime-modules 0.146
            // refuses them unless resolveDmGroupMembers names the members.
            // The list is stored in chat-conversations when the group is
            // created (POST /api/chat/dm-groups) and only counts when it
            // hashes to the channel; see dm-groups.ts.
            this._dmGroups = new DmGroupDirectory({
                store: new DdbDmGroupStore({
                    ddbClient: this.dynamoClient,
                    tableName: chatTables.conversations.tableName,
                    channelIndexName: chatTables.conversations.channelIndexName,
                }),
                logger: this.logger,
                pubSub: this.pubSub ? {
                    publish: (topic: string, payload: string) => this.pubSub!.publish(topic, payload),
                    subscribe: (topic: string, handler: (payload: string) => void) => {
                        const subId = this.pubSub!.subscribe(topic, (_topic: string, payload: unknown) => {
                            handler(typeof payload === 'string' ? payload : String(payload));
                        });
                        return () => { try { this.pubSub!.unsubscribe(subId); } catch { /* */ } };
                    },
                } : null,
            });
            const dmGroups = this._dmGroups;
            // Reactions and pins are chat state, but they are not the chat
            // service's business: reactions belong to ReactionService (wired
            // below as its durable store) and pins are read and written over
            // HTTP. Both are built here because both key on channelId and
            // share the chat table's 90-day retention.
            this._messageReactionsStore = new DdbMessageReactionsStore({
                ddbClient: this.dynamoClient,
                tableName: tableName(process.env.DYNAMODB_CHAT_REACTIONS_TABLE || 'chat-reactions'),
                logger: this.logger,
            });
            this._pinsStore = new DdbPinsStore({
                ddbClient: this.dynamoClient,
                tableName: tableName(process.env.DYNAMODB_CHAT_PINS_TABLE || 'chat-pins'),
                logger: this.logger,
            });
            // Read receipts — how far each member has read each channel. One
            // row per (channel, userId), 90-day TTL like the messages it
            // refers to. Without this the chat service falls back to its own
            // in-memory store, which dies with the node and is invisible to
            // the other nodes' replays.
            this._readReceiptsStore = chatTables.reads;
            // PR-W2.9: wrap the per-channel router with the ownership gate.
            // `ChatService.handleSendMessage` fires `chatStore.putMessage`
            // on whichever gateway node received the inbound WS frame; under
            // N>1 every non-owner that fields a `chat send` would issue a
            // duplicate DDB write. The wrapper short-circuits those.
            //
            // The `isLocal` predicate consults the late-bound
            // RoomOwnershipService singleton via `_roomOwnershipSvcRef.current`,
            // matching the snapshot-store gate pattern. While the ref is null
            // (early boot, or NullRoomOwnershipService) we fail OPEN — writes
            // proceed, preserving the N=1 contract.
            const chatOwnershipRef = this._roomOwnershipSvcRef;

            // @-mention → notification, between the DDB write and the ownership gate.
            //
            // INSIDE the ownership gate deliberately: the gate short-circuits
            // non-owner replicas, so under N>1 exactly one node reaches this
            // decorator and each mention notifies once. Wrapping the other way round
            // would fan out once per replica that fielded the frame.
            //
            // The notifier resolves at CALL time, not construction time:
            // NotificationService is registered later in boot than the chat store is
            // built, so capturing it here would capture undefined.
            const chatServicesRef = this.services;
            const mentionAwareChatStore = new MentionNotifyingChatStore({
                inner: channelAwareChatStore,
                notifier: {
                    notifyUser: async (userId: string, input: any) => {
                        const svc: any = chatServicesRef?.get?.('notification');
                        if (!svc?.notifyUser) return undefined;
                        return svc.notifyUser(userId, input);
                    },
                },
                logger: this.logger,
            });
            const chatStore = new OwnershipGatedChatStore({
                inner: mentionAwareChatStore,
                isLocal: (channelId: string) => {
                    const svc = chatOwnershipRef.current;
                    if (!svc || typeof svc.isEnabled !== 'function' || !svc.isEnabled()) {
                        return true;
                    }
                    let owner: { isLocal?: boolean } | null = null;
                    try { owner = svc.getOwner(channelId); } catch { owner = null; }
                    return owner == null ? true : owner.isLocal !== false;
                },
                onSkip: (reason: 'not_owner') => {
                    try { promMetrics.recordChatWriteSkipped(reason); } catch { /* metric must never break the send path */ }
                },
                logger: this.logger,
            });
            // Who is in each channel and from when they may read it. A channel
            // with no rows is open (every channel's behaviour before this);
            // the first "add people" closes it (chat-members).
            // NFR #105: every committed membership write signals the Active
            // Now access re-check for that viewer on whichever replica holds
            // their streams (see membershipSignal.ts).
            const membershipStore = this.pubSub
                ? withMembershipAccessSignal(chatTables.members, (topic, payload) => this.pubSub!.publish(topic, payload), this.logger)
                : chatTables.members;
            // chatOptions() wires the conversations index on every hook: a
            // DM send indexes both members, a channel send the sender and
            // recipients, an edit / delete / patched card re-indexes (a DM's
            // pair, never just the sender; a delete previews "Message
            // deleted"), a join seeds the audience, channelAudience reads
            // the channel-index GSI, and read receipts go to chat-reads. The
            // app adds only the notifications; its chatStore and
            // membershipStore replace the store's with the decorated ones.
            const chatOptions = chatTables.chatOptions({
                // onDmMessage — push a notification to the OTHER members
                // (sender excluded), which lights unread badges.
                onDmMessage: (info) => this._notifyChatMembers(info, 'dm notification failed'),
                // Rooms and named channels (realtime-modules >= 0.46.2): the
                // same notification for a closed channel's members / an open
                // channel's subscribers, sender excluded by the service, so a
                // member who is not looking gets an unread count and the
                // rail re-sorts — the way a dm always did.
                onChannelMessage: (info) => this._notifyChatMembers(info, 'channel notification failed'),
                // An edit or a delete notifies nobody — a change to what was
                // said is not new traffic — so onMessageChanged is the
                // store's alone.
            });
            // A hashed group's members are not in its name, so the library
            // hands the DM hooks an empty list; fill it from the directory so
            // the conversations index and the notifications reach the group.
            const indexDmMessage = chatOptions.onDmMessage;
            if (indexDmMessage) {
                chatOptions.onDmMessage = function (this: unknown, info: any) {
                    const members = info.members?.length ? info.members : (dmGroups.resolve(info.channel) ?? []);
                    return indexDmMessage.call(this, { ...info, members });
                };
            }
            const chatService: any = new ChatService({
                ...chatOptions,
                chatStore,
                membershipStore,
                messageRouter: this.messageRouter,
                logger: this.logger,
                metricsCollector: this.metricsCollector,
                authz: (clientId: string, channel: string): boolean => {
                    // enforceChannelPermission already calls service.sendError on
                    // denial with the rich AUTHZ_CHANNEL_DENIED envelope. The
                    // library treats `false` as "stop here" and does not emit
                    // another frame.
                    return enforceChannelPermission(chatService, clientId, channel);
                },
                maxMessagesPerChannel: CHAT_MAX_MESSAGES_PER_CHANNEL,
                maxMessageLength: CHAT_MAX_MESSAGE_LENGTH,
                maxChannelNameLength: MAX_CHANNEL_NAME_LENGTH,
                defaultHistoryLimit: CHAT_DEFAULT_HISTORY_LIMIT,
                joinHistoryLimit: CHAT_JOIN_HISTORY_LIMIT,
                cacheCleanupIntervalMs: CHAT_CACHE_CLEANUP_INTERVAL_MS,
                // DM support (realtime-modules >= 0.23.0):
                //   identityResolver — stamps first-class userId on every
                //     message from the connection's authenticated context
                //     (same registry lookup the call-service spoof guard
                //     uses) and drives chat:dm:* membership enforcement.
                //     (onDmMessage and the other index hooks come from
                //     chatOptions above.)
                // Hashed group DMs: members recorded at creation (dm-groups.ts).
                resolveDmGroupMembers: (channel: string) => dmGroups.resolve(channel),
                identityResolver: (clientId: string) => {
                    const entry: any = (this.messageRouter as any).localClients?.get?.(clientId);
                    const ctx = entry?.metadata?.userContext;
                    if (!ctx?.userId) return null;
                    return {
                        userId: ctx.userId as string,
                        displayName: (ctx.displayName ?? ctx.name ?? undefined) as string | undefined,
                    };
                },
            });
            if (process.env.ACTIVE_NOW_WORK_GRAPH_ENABLED === 'true') {
                const serviceAuthSecret = (process.env.SERVICE_AUTH_SECRET || '').trim();
                const credentialId = (process.env.WORK_GRAPH_GATEWAY_CREDENTIAL_ID || '').trim();
                if (!serviceAuthSecret || !credentialId) {
                    throw new Error('SERVICE_AUTH_SECRET and WORK_GRAPH_GATEWAY_CREDENTIAL_ID are required for work graph source publishing');
                }
                const identityForClient = async (clientId: string): Promise<GatewayWorkGraphIdentity | null> => {
                    const entry: any = (this.messageRouter as any).localClients?.get?.(clientId);
                    const ctx = entry?.metadata?.userContext;
                    const actorId = typeof ctx?.userId === 'string' ? ctx.userId : '';
                    const organizationId = typeof ctx?.orgId === 'string' ? ctx.orgId : '';
                    return actorId && organizationId
                        ? { actorId, organizationId, sourceSubject: actorId }
                        : null;
                };
                const identityForUser = async (userId: string): Promise<GatewayWorkGraphIdentity | null> => {
                    const matches: GatewayWorkGraphIdentity[] = [];
                    for (const entry of (this.messageRouter as any).localClients?.values?.() ?? []) {
                        const ctx = entry?.metadata?.userContext;
                        if (ctx?.userId === userId && typeof ctx.orgId === 'string' && ctx.orgId) {
                            matches.push({ actorId: userId, organizationId: ctx.orgId, sourceSubject: userId });
                        }
                    }
                    const organizations = new Set(matches.map((identity) => identity.organizationId));
                    return organizations.size === 1 ? (matches[0] ?? null) : null;
                };
                // NFR #54: one replica drains the outbox (a dc LeasedKVLock on
                // the chat table); the others only publish inline.
                const drainLease = new OutboxDrainLease({
                    store: createChatTableLeaseStore({ ddbClient: this.dynamoClient!, tableName: chatTableName }),
                    ownerId: `${this.nodeManager.nodeId}@${Date.now()}`,
                });
                const sourcePublisher = new GatewayWorkGraphSourcePublisher({
                        drainGate: () => drainLease.isDrainer(),
                        platformApiUrl: process.env.PLATFORM_API_URL || 'http://platform-api:3001',
                        serviceAuthSecret,
                        credentialId,
                        outbox: new DdbWorkGraphSourceOutbox({
                            ddbClient: this.dynamoClient!,
                            tableName: chatTableName,
                        }),
                        logger: {
                            warn: (message, fields) => this.logger.warn(fields ?? {}, message),
                            error: (message, fields) => this.logger.error(fields ?? {}, message),
                        },
                    });
                const sourceHooks = new GatewayWorkGraphSourceHooks({
                    publisher: sourcePublisher,
                    identities: { resolveClient: identityForClient, resolveUser: identityForUser },
                    logger: {
                        warn: (message, fields) => this.logger.warn(fields ?? {}, message),
                        error: (message, fields) => this.logger.error(fields ?? {}, message),
                    },
                });
                sourceHooks.attachChatService(chatService);
                // NFR #76: a failed tick (DynamoDB down) is logged and backs
                // off; it never reaches the process as an unhandled rejection.
                const drainTick = createBackoffTick('work-graph source outbox drain', async () => {
                    const wasDrainer = drainLease.isDrainer();
                    if (await drainLease.tick() && !wasDrainer) {
                        this.logger.info({ owner: drainLease.ownerId }, 'work-graph source outbox: this replica is the drainer');
                    }
                    await sourcePublisher.drainOnce();
                }, { logger: this.logger });
                const sourceDrain = setInterval(() => { void drainTick(); }, 1_000);
                sourceDrain.unref?.();
                void drainTick();
                Object.assign(sourceHooks, {
                    shutdown: async () => {
                        clearInterval(sourceDrain);
                        await sourcePublisher.drainOnce(100);
                        await drainLease.stop();
                    },
                });
                this.services.set('work-graph-source-hooks', sourceHooks);
            }
            // NFR #176: history/members/receipts/addMembers skip the library's authz hook.
            guardChannelActions(chatService, ['history', 'members', 'receipts', 'addMembers']);
            this.services.set('chat', chatService);

            // Wire ownership cleanup at the adapter layer (gateway-specific).
            // The in-tree service auto-registered in its constructor; here we
            // do it explicitly at the wiring site, matching the Reaction/Cursor
            // pattern. Coordinator.start() is a no-op when the ownership
            // feature flag is off, so behavior is unchanged when disabled.
            try {
                const coordinator = getOwnershipCleanupCoordinator();
                coordinator.registerCleanupHandler('chat', {
                    onLost: async (roomId: string) => {
                        if (!roomId) return;
                        const hadCache = chatService.channelCaches.delete(roomId);
                        this.logger.info(
                            `chat-service flushed in-memory buffer for roomId ${roomId}` +
                                (hadCache ? '' : ' (no buffer present)')
                        );
                    },
                    onGained: async (roomId: string) => {
                        // Chat does not hydrate on ownership gain — the LRU
                        // cache lazily backfills from DynamoDB on the next
                        // handleGetHistory call. Just log for observability.
                        this.logger.debug(
                            `chat-service ownership gained for roomId ${roomId} (no-op; cache lazily rehydrates from DynamoDB)`
                        );
                    },
                });
            } catch (err: any) {
                this.logger.warn('chat-service: failed to register ownership cleanup handlers', {
                    error: err && err.message,
                });
            }

            this.logger.info('✅ Chat service initialized');
        }

        if (config.server.enabledServices.includes('presence')) {
            // PR-W2.4 wire-up (hub#1393): inject the sweeper-leader gate as
            // a late-bound closure. The presence cleanup paths
            // (presence-service.ts:763, 809) call this on every tick; we
            // default to true when the leader ref isn't populated yet so
            // pre-bootstrap ticks behave like N=1 (this node sweeps).
            // Presence calls `recordCleanupSkipped('presence_stale_clients',
            // 'not_leader')` inline at the gate — no separate skip hook needed.
            const presenceService = new PresenceService(
                this.messageRouter,
                this.nodeManager,
                this.logger,
                this.metricsCollector,
                {
                    sweeperIsLeader: () => this._sweeperLeaders.presence
                        ? this._sweeperLeaders.presence.isLeader()
                        : true,
                },
            );
            this.services.set('presence', presenceService);
            this.logger.info('✅ Presence service initialized');
        }

        if (config.server.enabledServices.includes('cursor')) {
            // Gateway owns the authz hook (enforceChannelPermission), timing
            // tunables (CURSOR_* constants), and ownership-cleanup-coordinator
            // glue (registers cleanupRoom as the `onLost` handler so
            // room-eviction flushes cursor state). Coordinator's start() is a
            // no-op when the ownership feature flag is off.
            // Self-reference in the authorizeChannel closure forces an
            // explicit annotation — TS7022/7023 otherwise. The closure
            // captures the binding by reference (initialized below) so
            // hoisting is fine at runtime.
            const cursorService: any = new CursorService({
                messageRouter: this.messageRouter,
                logger: this.logger,
                metricsCollector: this.metricsCollector,
                config: {
                    throttleInterval: CURSOR_THROTTLE_INTERVAL_MS,
                    cursorTTL: CURSOR_TTL_MS,
                    cleanupInterval: CURSOR_CLEANUP_INTERVAL_MS,
                    authorizeChannel: (clientId: string, channel: string): boolean =>
                        enforceChannelPermission(cursorService, clientId, channel),
                },
            });
            try {
                const coordinator = getOwnershipCleanupCoordinator();
                coordinator.registerCleanupHandler('cursors', {
                    onLost: async (roomId: string) => cursorService.cleanupRoom(roomId),
                    onGained: async (roomId: string) => {
                        // Cursors are ephemeral — no hydrate semantics.
                        this.logger.debug(
                            `cursor-service ownership gained for roomId ${roomId} (no-op; cursors don't hydrate)`,
                        );
                    },
                });
                this.logger.debug('cursor-service: registered ownership cleanup handlers');
            } catch (err: any) {
                this.logger.warn('cursor-service: failed to register ownership cleanup handlers', {
                    error: err && err.message,
                });
            }
            // NFR #176: update/get skip the library's authorizeChannel.
            guardChannelActions(cursorService, ['update', 'get']);
            this.services.set('cursor', cursorService);
            this.logger.info('✅ Cursor service initialized');
        }

        if (config.server.enabledServices.includes('reaction')) {
            // Gateway wires two concerns at the adapter layer:
            //   1. authorizeChannel — enforceChannelPermission interceptor
            //      (handles userContext + checkChannelPermission + rich
            //      AUTHZ_CHANNEL_DENIED error frames via the service's own sendError).
            //   2. ownership-cleanup-coordinator — cleanupRoom registered as the
            //      onLost handler so reaction history is flushed when this node
            //      loses room ownership. onGained is a no-op (reactions don't hydrate).
            const reactionService: any = new ReactionService({
                messageRouter: this.messageRouter,
                logger: this.logger,
                metricsCollector: this.metricsCollector,
                config: {
                    maxHistorySize: REACTION_MAX_HISTORY,
                    maxChannelNameLength: MAX_CHANNEL_NAME_LENGTH,
                    // Durable reactions (rm >= 0.33). Only reactions that name
                    // a target reach this store — the floating emoji thrown at
                    // a call stays ephemeral and keeps going to the event
                    // catalog through onReaction below. Null when the chat
                    // service is disabled, which correctly leaves reactions
                    // ephemeral rather than half-persisted.
                    store: this._messageReactionsStore,
                    authorizeChannel: (clientId: string, channel: string): boolean => {
                        // enforceChannelPermission already calls service.sendError
                        // on denial with the rich AUTHZ_CHANNEL_DENIED envelope.
                        // Returning false here causes the library to ALSO send a
                        // generic deny frame — acceptable for the lift; downstream
                        // clients treat any reaction error frame as authz failure.
                        return enforceChannelPermission(reactionService, clientId, channel);
                    },
                    // Call-reaction identity + durable capture (rm >= 0.24.0):
                    //   identityResolver — stamps first-class userId/displayName on
                    //     every reaction from the connection's authenticated
                    //     context (same registry lookup ChatService uses).
                    identityResolver: (clientId: string) => {
                        const entry: any = (this.messageRouter as any).localClients?.get?.(clientId);
                        const ctx = entry?.metadata?.userContext;
                        if (!ctx?.userId) return null;
                        return {
                            userId: ctx.userId as string,
                            displayName: (ctx.displayName ?? ctx.name ?? undefined) as string | undefined,
                        };
                    },
                    //   resolveSender — the same identity, plus the sender's
                    //     org: the auth context names it `orgId`, the library
                    //     reads `org` (rm 0.99.0 hands it to onReaction only).
                    resolveSender: reactionSender,
                    //   onReaction — durable capture for IN-CALL reactions only
                    //     (`call:`-prefixed channels). Publishes
                    //     `call:reaction.recorded` through the same event-catalog
                    //     handle GatewayActivityService uses for
                    //     `activity.recorded`, with the same bounded
                    //     retry/backoff tunables. Fire-and-forget: the library
                    //     invokes this AFTER broadcast and swallows failures, and
                    //     the retry promise never bubbles — a catalog outage can
                    //     never break the live reaction fan-out. The payload
                    //     carries `orgId` = the SENDER's org (reaction.org), which
                    //     platform-api's consumer files the row under.
                    onReaction: (reaction: any) => {
                        const payload = callReactionRecorded(reaction);
                        if (!payload) return;
                        // Catalog is wired asynchronously after service init;
                        // read lazily. Reactions before catalog startup simply
                        // skip the durable copy (matches activity semantics).
                        const catalog = this._eventCatalog;
                        if (!catalog || typeof catalog.publish !== 'function') return;
                        void retryWithBackoff(
                            () => catalog.publish('call:reaction.recorded', payload) as Promise<void>,
                            {
                                maxAttempts: ACTIVITY_PUBLISH_MAX_ATTEMPTS,
                                initialDelayMs: ACTIVITY_PUBLISH_BACKOFF_BASE_MS,
                                multiplier: 2,
                                maxDelayMs: Number.MAX_SAFE_INTEGER,
                                onRetry: (err: any, attempt: number) => {
                                    this.logger.warn('[reaction] call:reaction.recorded publish failed; retrying', {
                                        reactionId: payload.reactionId,
                                        attempt,
                                        maxAttempts: ACTIVITY_PUBLISH_MAX_ATTEMPTS,
                                        error: err && err.message,
                                    });
                                },
                            },
                        ).catch((err: any) => {
                            this.logger.error(
                                '[reaction] call:reaction.recorded publish failed after retries; durable copy dropped',
                                { reactionId: payload.reactionId, attempts: ACTIVITY_PUBLISH_MAX_ATTEMPTS, error: err && err.message },
                            );
                        });
                    },
                },
            });
            // NFR #176: send skips the library's authorizeChannel.
            guardChannelActions(reactionService, ['send']);
            this.services.set('reaction', reactionService);

            // Wire ownership cleanup at the adapter layer (gateway-specific).
            try {
                // eslint-disable-next-line @typescript-eslint/no-var-requires
                const { getOwnershipCleanupCoordinator } = require('./services/ownership-cleanup-coordinator');
                const coordinator = getOwnershipCleanupCoordinator();
                coordinator.registerCleanupHandler('reactions', {
                    onLost: async (roomId: string) => reactionService.cleanupRoom(roomId),
                    onGained: async (_roomId: string) => {
                        // Reactions are ephemeral — no hydrate semantics.
                    },
                });
            } catch (err: any) {
                this.logger.warn('reaction-service: failed to register ownership cleanup handlers', {
                    error: err && err.message,
                });
            }

            this.logger.info('✅ Reaction service initialized');
        }

        if (config.server.enabledServices.includes('crdt')) {
            // CRDT Cut 2: wire the realtime-modules orchestrator with
            // gateway-owned DDB + Redis adapters and the gateway's authz
            // interceptor as the per-channel permission hook.
            // Import is aliased locally to avoid the same-name `const` at
            // line 469 (audit-log wiring) hoisting and producing
            // "used before declaration" errors here.
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const { tableName: ddbTableName } = require('./lib/ddb-table-name') as typeof import('./lib/ddb-table-name');
            const innerSnapshotStore = new DdbSnapshotStore({
                ddbClient: this.dynamoClient,
                tableName: ddbTableName(process.env.DYNAMODB_CRDT_TABLE || 'crdt-snapshots'),
            });
            // PR-W2.2: wrap the DDB snapshot store with the ownership gate.
            // The Wave 4 lift moved CRDTService + SnapshotManager into
            // @connorhoehn/realtime-modules/server, so we can't add a check
            // inside the periodic writer loop without an RM bump. Instead the
            // gateway-side adapter short-circuits non-owner writes here.
            //
            // The `isLocal` predicate consults the late-bound
            // RoomOwnershipService singleton via `_roomOwnershipSvcRef.current`,
            // which is populated by `_attachPeerMessagingWhenReady` once the
            // cluster bootstrap finishes. Pending/failed bootstrap and unknown
            // ownership reject writes. Only explicit routing opt-out bypasses
            // the check; a fallback Null service is not proof of ownership.
            const ownershipRef = this._roomOwnershipSvcRef;
            const snapshotStore = new OwnershipGatedSnapshotStore({
                inner: innerSnapshotStore,
                isLocal: (channelId: string) => snapshotOwnerIsLocal(
                    ownershipRef.current, channelId, isOwnershipRoutingEnabled(),
                ),
                onSkip: (reason: 'not_owner') => {
                    try { promMetrics.recordCrdtSnapshotSkipped(reason); } catch { /* metric must never break the loop */ }
                },
                logger: this.logger,
            });
            const metadataStore = new DdbMetadataStore({
                ddbClient: this.dynamoClient,
                tableName: ddbTableName(process.env.DYNAMODB_DOCUMENTS_TABLE || 'crdt-documents'),
                // Folders (documents-folders R1): folder records + each
                // document's placement, in the same store as the tree.
                foldersTableName: ddbTableName(process.env.DYNAMODB_DOCUMENT_FOLDERS_TABLE || 'crdt-document-folders'),
            });
            // PR-W2.10: wrap the Redis hot cache with the ownership gate.
            // The library writes the post-apply doc state to Redis after
            // every CRDT update; under N>1 every replica racing the same
            // key wastes Redis throughput and risks last-write-wins
            // overwrites of the owner's view. The wrapper short-circuits
            // writes from non-owner replicas while leaving reads/del
            // pass-through (non-owners still serve hydrate from cache).
            // Same fail-OPEN contract as the snapshot + chat gates.
            const innerHotCache = new RedisHotCache({ redisClient: this.redisPublisher });
            const hotCacheOwnershipRef = this._roomOwnershipSvcRef;
            const hotCache = new OwnershipGatedHotCache({
                inner: innerHotCache,
                isLocal: (channelId: string) => {
                    const svc = hotCacheOwnershipRef.current;
                    if (!svc || typeof svc.isEnabled !== 'function' || !svc.isEnabled()) {
                        return true;
                    }
                    let owner: { isLocal?: boolean } | null = null;
                    try { owner = svc.getOwner(channelId); } catch { owner = null; }
                    return owner == null ? true : owner.isLocal !== false;
                },
                onSkip: (reason: 'not_owner') => {
                    try { promMetrics.recordCrdtHotCacheSkipped(reason); } catch { /* metric must never break the apply loop */ }
                },
                logger: this.logger,
            });
            const crdtService = new CRDTService({
                messageRouter: this.messageRouter,
                snapshotStore,
                metadataStore,
                hotCache,
                logger: this.logger,
                metricsCollector: this.metricsCollector,
                authz: authorizeDocumentOperation,
                // A document created inside a conversation says so in that
                // conversation. The thread is where people look for what
                // happened, and a document that appears only in a tab nobody
                // opened may as well not have been created.
                //
                // A real, persisted chat message rather than a live-only
                // frame: an event only the people watching at the time saw is
                // not a record of anything, and the thread would disagree with
                // itself on the next reload.
                onDocumentCreated: (doc) => {
                    const chatService: any = this.services?.get?.('chat');
                    if (!chatService?.postSystemMessage) return;
                    const who = doc.createdByName || doc.createdBy;
                    return Promise.resolve(chatService.postSystemMessage(
                        doc.channel,
                        `${who} created ${doc.title || 'a document'}`,
                        {
                            // `kind` is what turns the row into a card rather
                            // than a line of grey text.
                            kind: 'document',
                            documentId: doc.documentId,
                            title: doc.title,
                            icon: doc.icon,
                            createdBy: doc.createdBy,
                            displayName: doc.createdByName ?? undefined,
                        },
                    )).then((posted: any) => { this._indexSystemMessage(doc.channel, posted); return posted; });
                },
            });
            const sourceHooks = this.services.get('work-graph-source-hooks') as GatewayWorkGraphSourceHooks | undefined;
            sourceHooks?.attachCrdtService(crdtService);
            // A message's document reference becomes a `discussed` edge only
            // after the gateway's own metadata confirms the document belongs
            // to that very conversation. The browser's claim is never enough.
            if (sourceHooks && typeof (metadataStore as any)?.getDocument === 'function') {
                sourceHooks.setConversationRelatedResourceResolver(createDocumentReferenceResolver({
                    documents: metadataStore as any,
                    hooks: sourceHooks,
                    logger: {
                        warn: (message, fields) => this.logger.warn(fields ?? {}, message),
                    },
                }));
            }
            // NFR #176: a documentId and a channel naming different documents are refused.
            guardCrdtChannelBinding(crdtService as any);
            this.services.set('crdt', crdtService);
            this.logger.info('✅ CRDT service initialized');

            // Folders for documents (documents-folders R1). Same metadata
            // store, same document policy: `read` decides what a viewer sees,
            // `update` (edit rights) decides what they may move. The policy's
            // own error frames are suppressed — a list filters silently.
            const { DocumentFolderService } = require('./realtime-fanout/document-folders/DocumentFolderService') as typeof import('./realtime-fanout/document-folders/DocumentFolderService');
            const folderPolicyHost = {
                messageRouter: this.messageRouter,
                logger: this.logger,
                metricsCollector: this.metricsCollector,
                sendError: () => { /* quiet: a denied row is filtered, not reported */ },
            };
            this.services.set('document-folders', new DocumentFolderService({
                messageRouter: this.messageRouter as any,
                metadataStore: metadataStore as any,
                authorize: (clientId, channel, action) => authorizeDocumentOperation(clientId, channel, folderPolicyHost, action),
                logger: this.logger,
                metricsCollector: this.metricsCollector,
            }));
            this.logger.info('✅ Document folders service initialized');
        }

        // Social service is always enabled — WS-side subscription fan-out.
        // NFR #176: the library subscribes any channelId with no authz hook.
        const socialService = guardSocialService(new SocialService({
            messageRouter: this.messageRouter,
            logger: this.logger,
            metricsCollector: this.metricsCollector,
        }) as any);
        this.services.set('social', socialService);
        this.logger.info('✅ Social service initialized');

        // Call service — wires both prom counter (wsg_call_actions_total) and
        // CloudWatch (`Call.<kind>.<action>`) sinks via the `recordCallAction` callback.
        const callMetricsCollector = this.metricsCollector;
        // SKIP_AUTH=true: dev/test mode where every connection ends up as
        // 'dev-user' anyway, so callerId-spoofing isn't a real risk. Skip
        // the authorize check so the dev loop with one tab acting as
        // multiple identities (via ?as=hank) keeps working.
        const callAuthEnforced = !skipAuthEnabled();
        const callMessageRouterRef = this.messageRouter;
        // Where each call's card is (this node, then Redis, then the thread) —
        // see src/call/call-card.ts. Redis is optional; without it the index
        // is per process, which is exactly right for a single-node run.
        const callCardIndex = makeCallCardIndex(this.redisPublisher ?? null, this.logger);
        // participantClientIds are CONNECTIONS: the same person on two tabs
        // is two entries, and a clientId is not a person. Resolve to userIds
        // and dedupe, because a card showing one person twice is wrong twice
        // over. Only connections on THIS node resolve; a peer node's people
        // are named by whoever posts from there.
        const resolveCallParticipants = (clientIds: string[]): Map<string, { userId: string; displayName?: string }> => {
            const router: any = callMessageRouterRef;
            const byUser = new Map<string, { userId: string; displayName?: string }>();
            for (const cid of clientIds ?? []) {
                const userId = typeof router?.getUserIdForClient === 'function'
                    ? router.getUserIdForClient(cid)
                    : null;
                if (!userId || byUser.has(userId)) continue;
                const ctx = router?.localClients?.get?.(cid)?.metadata?.userContext;
                byUser.set(userId, {
                    userId,
                    displayName: typeof ctx?.displayName === 'string' ? ctx.displayName : undefined,
                });
            }
            return byUser;
        };
        // Lazy import + instantiate the binding repository — only used
        // when recording is wired downstream. Failing to construct
        // (e.g. DDB unreachable at boot) shouldn't crash the gateway.
        let callBindingRepo: any = null;
        try {
            const { CallSessionBindingRepository } = require('./realtime-fanout/call/CallSessionBindingRepository');
            callBindingRepo = new CallSessionBindingRepository();
        } catch (e: any) {
            this.logger.warn(`[CallService] binding repo init failed: ${e?.message ?? e} — bindings disabled`);
        }
        // P1 — bridge our RedisPubSubManager to the narrow
        // CallCrossNodePubSub contract so CallService stays decoupled
        // from distributed-core specifics. Single-node deployments
        // leave this null and CallService falls back to local-only.
        const callPubSubBridge = this.pubSub ? {
            publish: (topic: string, payload: string) => this.pubSub!.publish(topic, payload),
            subscribe: (topic: string, handler: (payload: string) => void) => {
                // distributed-core RedisPubSubManager.subscribe takes a
                // PubSubHandler(topic, payload, metadata) and returns a
                // subscriptionId. Wrap our narrower (payload)=>void
                // handler + return an unsubscribe fn keyed by that id.
                const subId = this.pubSub!.subscribe(topic, (_topic: string, payload: unknown) => {
                    handler(typeof payload === 'string' ? payload : String(payload));
                });
                return () => {
                    try { this.pubSub!.unsubscribe(subId); } catch { /* */ }
                };
            },
        } : undefined;
        // P5.2 — sibling-tab `accepted` fan-out needs a sync
        // `getUserIdForClient(clientId)` accessor. Lane 2 fix:
        // MessageRouter now exposes a cross-node-aware version (local
        // lookup first, then a pub/sub-fed mirror for clients on peer
        // nodes), so no per-server override is needed. The local-only
        // override previously here silently broke sibling-tab dismiss
        // whenever the accepter and their other tabs landed on
        // different replicas. Reference kept for parity with the
        // authorize hook below which still reaches into localClients
        // directly (that hook is correct to be local-only — authorize
        // gates the SENDING client which is by definition on this
        // node).
        const callRouterWithUserLookup: any = this.messageRouter;
        // W11 — Redis-backed CallStateStore. When Redis is wired, peer
        // nodes + restarts see consistent call membership instead of
        // each replica owning its own in-memory Map. Falls back to
        // null (in-memory only) when redisPublisher is null.
        let callStateStore: any = null;
        if (this.redisPublisher) {
            try {
                const { RedisCallStateStore } = require('./realtime-fanout/call/CallStateStore');
                callStateStore = new RedisCallStateStore(this.redisPublisher);
            } catch (e: any) {
                this.logger.warn(`[CallService] RedisCallStateStore init failed: ${e?.message ?? e} — falling back to in-memory only`);
            }
        }
        // In-document calls (docs/design/document-calls SPEC §4.2-4.3): the
        // shared live meta (title, review documents, presenter, per-person
        // ring state) is a Redis hash every replica reads — no call owner.
        // Without Redis (single-process dev) it lives in this process.
        let documentCallMetaStore: any = null;
        try {
            // eslint-disable-next-line global-require
            const rmCall = require('@connorhoehn/realtime-modules/call');
            // eslint-disable-next-line global-require
            const { adaptMetaRedis } = require('./realtime-fanout/call/documentCallWiring');
            documentCallMetaStore = this.redisPublisher
                ? new rmCall.RedisDocumentCallMetaStore(adaptMetaRedis(this.redisPublisher))
                : new rmCall.InMemoryDocumentCallMetaStore();
        } catch (e: any) {
            this.logger.warn(`[CallService] document-call meta store init failed: ${e?.message ?? e} — document calls have no shared meta`);
        }
        // eslint-disable-next-line global-require
        const { makeIsClientAlive, makeOfflineInviteNotifier, makePlatformDocumentCallReporter } = require('./realtime-fanout/call/documentCallWiring');
        const callService = new CallService({
            messageRouter: callRouterWithUserLookup,
            logger: this.logger,
            // realtime-modules 0.146 refuses every untargeted invite. The
            // header's shared hangout (`global-hangout`) is the one lobby
            // where ringing everyone is the feature; it is opted back in
            // here and every other lobby stays refused
            // (CALL_AMBIENT_INVITE_LOBBIES overrides the list; "" = none).
            ambientInviteLobbies: ambientInviteLobbiesFromEnv(process.env),
            crossNodePubSub: callPubSubBridge,
            stateStore: callStateStore,
            // PR-W2.4 wire-up (hub#1393): inject the sweeper-leader gate +
            // skip metric hook as late-bound closures. CallService's
            // inviteSweep tick (CallService.ts:189-194) consults these on
            // every tick; we default to true when the leader ref isn't
            // populated yet so pre-bootstrap ticks behave like N=1 (this
            // node sweeps). On non-leader replicas the tick is skipped AND
            // `cleanup_skipped_total{sweeper=call_invite, reason=not_leader}`
            // is incremented so operators see how often the gate fires.
            sweeperIsLeader: () => this._sweeperLeaders.call
                ? this._sweeperLeaders.call.isLeader()
                : true,
            onSweepSkipped: (reason: 'not_leader') => {
                try { promMetrics.recordCleanupSkipped('call_invite', reason); }
                catch { /* metric hook must not crash the tick */ }
            },
            ...(documentCallMetaStore ? { metaStore: documentCallMetaStore } : {}),
            // A tab closed without Leave: after the rejoin grace the person
            // leaves platform-api's roster, and an empty call ends there too
            // (otherwise the document offers "Join · 1" into nobody).
            platformReporter: makePlatformDocumentCallReporter({
                baseUrl: process.env.PLATFORM_API_URL || 'http://platform-api:3001',
                logger: this.logger,
            }),
            // An invitee with no connected client on ANY replica gets an
            // inbox entry with the invite link instead of a ring. The
            // notification service is registered further down, so resolve
            // it at call time.
            onOfflineInvite: makeOfflineInviteNotifier({
                getNotificationService: () => this.services.get('notification') ?? null,
                logger: this.logger,
            }),
            // Sweep-leader roster prune: a client whose replica died (its
            // heartbeat expired) is dropped and announced `left`.
            isClientAlive: makeIsClientAlive({
                redis: this.redisPublisher,
                nodeId: this.nodeManager.nodeId,
                isLocalClient: (clientId: string) => !!(this.messageRouter as any)?.localClients?.has?.(clientId),
            }),
            config: {
                // Prevent callerId-spoofing: the caller in the envelope
                // must match the authenticated userContext.userId of the
                // sending connection. Without this, any authed client
                // could send `invite` with `callerId: 'someone-else'` and
                // appear as that user on the target's ringer.
                authorize: (clientId: string, action: string, data: { callerId?: unknown }) => {
                    if (!callAuthEnforced) return true;
                    const declared = typeof data?.callerId === 'string' ? data.callerId : null;
                    // No declared callerId = no spoof — let downstream
                    // routing decide whether it's required (invite needs
                    // callerId for self-filter; ended/declined tolerate
                    // omission).
                    if (!declared) return true;
                    const entry: any = (callMessageRouterRef as any).localClients?.get?.(clientId);
                    const authed = entry?.metadata?.userContext?.userId ?? null;
                    if (!authed) {
                        // Unauthenticated connections can't claim ANY identity.
                        return false;
                    }
                    if (declared !== authed) {
                        this.logger.warn(
                            `[CallService.authorize] DENIED ${action} from client ${clientId}: ` +
                            `declared callerId=${declared} ≠ authed userId=${authed}`,
                        );
                        return false;
                    }
                    return true;
                },
                // Hashed group DM lobbies (`dmg:<hash>`): the same member
                // lists chat uses; without them status / join / watch on a
                // group's lobby are refused to everyone (realtime-modules 0.146).
                resolveDmGroupMembers: (lobby: string) => this._dmGroups?.resolve(lobby) ?? null,
                // P0 — cross-user policy. Delegates to platform-api so the
                // policy lives next to the social graph (friends, orgs,
                // blocks). Returns true when the env var is unset (dev
                // mode) so Tilt keeps working without the endpoint.
                canCall: async (callerId: string, targetUserIds: string[]) => {
                    const policyUrl = process.env.CALL_POLICY_URL;
                    if (!policyUrl) return insecureDevMode(); // unset: allowed only in explicit dev mode
                    if (targetUserIds.length === 0) {
                        // Broadcast — for now require an explicit env flag
                        // before allowing ambient broadcast in prod.
                        return process.env.CALL_BROADCAST_ALLOWED === 'true';
                    }
                    try {
                        const url = new URL(policyUrl);
                        url.searchParams.set('callerId', callerId);
                        url.searchParams.set('targetUserIds', targetUserIds.join(','));
                        const ctl = new AbortController();
                        const timer = setTimeout(() => ctl.abort(), 2000);
                        const res = await fetch(url.toString(), {
                            signal: ctl.signal,
                            headers: { Authorization: `Bearer ${process.env.INTERNAL_SERVICE_TOKEN ?? ''}` },
                        });
                        clearTimeout(timer);
                        if (!res.ok) {
                            this.logger.warn(`[CallService.canCall] policy endpoint ${res.status} — failing closed`);
                            return false;
                        }
                        const body = (await res.json()) as { allowed?: boolean };
                        return body?.allowed === true;
                    } catch (e: any) {
                        this.logger.warn(`[CallService.canCall] policy fetch failed: ${e?.message ?? e} — failing closed`);
                        return false;
                    }
                },
                persistCallBinding: callBindingRepo
                    ? async (b: { callId: string; callerId: string; lobbyName: string; clientId: string; action: 'invite' | 'accepted' }) => {
                        // For invite/accepted we don't yet have the
                        // platform-api sessionId (the FE will POST
                        // /api/video/sessions separately). We persist a
                        // placeholder row keyed on callId + lobbyName so
                        // the webhook handler can later look up by
                        // lobbyName when it gets back the channelArn.
                        // The sessionId field is filled in by the
                        // webhook handler once the binding is observed.
                        await callBindingRepo.put({
                            callId: b.callId,
                            sessionId: `pending:${b.callId}`,
                            lobbyName: b.lobbyName,
                            callerId: b.callerId,
                            participants: [],
                            createdAt: new Date().toISOString(),
                        });
                    }
                    : undefined,
                // A call that happened in a conversation says so in that
                // conversation — the same rule documents follow via
                // onDocumentCreated. Before this, a call left NO trace in the
                // thread: you could not tell from the transcript that one had
                // happened, who was in it, or how long it took.
                //
                // One card per call, posted the moment the call is answered
                // (`live: true` — an invitation with a Join) and PATCHED in
                // place when it ends (`live: false` + the duration and roster
                // — the record). The patch is a `messageUpdated` frame, so
                // every open tab sees the card change without a reload, and
                // the stored message is what a reload reads back: a card
                // never advertises a call that ended while nobody was
                // watching, because the end is decided here on the server —
                // a hang-up, a dropped socket after the rejoin grace, or the
                // sweeper — not by whoever still had the thread open.
                //
                // See src/call/call-card.ts for the cross-replica bookkeeping.
                onCallStarted: async (summary: {
                    callId: string;
                    lobbyName: string;
                    callerId: string;
                    callerName?: string;
                    startedAt: number;
                    participantClientIds: string[];
                }) => {
                    const chatService: any = this.services?.get?.('chat');
                    if (!chatService?.postSystemMessage) return;
                    const channel = channelForCallCard(summary.lobbyName, channelForLobby);
                    if (!channel) return;
                    if (!(await callCardIndex.claim(summary.callId))) return;
                    const byUser = resolveCallParticipants(summary.participantClientIds);
                    const starter = summary.callerName || byUser.get(summary.callerId)?.displayName || undefined;
                    try {
                        const posted = await chatService.postSystemMessage(
                            channel,
                            callCardText('live', starter),
                            liveCallMetadata({
                                callId: summary.callId,
                                lobbyName: summary.lobbyName,
                                startedAt: summary.startedAt,
                                participants: Array.from(byUser.values()),
                                starter,
                            }),
                        );
                        this._indexSystemMessage(channel, posted);
                        if (posted?.id) {
                            await callCardIndex.remember(summary.callId, {
                                channel,
                                messageId: posted.id,
                                participants: Array.from(byUser.values()),
                            });
                        }
                    } catch (e: any) {
                        this.logger.warn(`[call→chat] failed to post live call card for ${summary.callId}: ${e?.message ?? e}`);
                    }
                },
                onCallMissed: async (summary: {
                    callId: string;
                    lobbyName: string;
                    callerId: string;
                    callerName?: string;
                    invitedAt?: number;
                    endedAt: number;
                    reason: 'cancelled' | 'declined' | 'no-answer';
                }) => {
                    const chatService: any = this.services?.get?.('chat');
                    if (!chatService?.postSystemMessage) return;
                    const channel = channelForCallCard(summary.lobbyName, channelForLobby);
                    if (!channel) return;
                    // The same claim as the live card: a call is one card,
                    // whichever way it ended.
                    if (!(await callCardIndex.claim(summary.callId))) return;
                    const starter = summary.callerName || undefined;
                    try {
                        const posted = await chatService.postSystemMessage(
                            channel,
                            callCardText('missed', starter),
                            missedCallMetadata({
                                callId: summary.callId,
                                lobbyName: summary.lobbyName,
                                invitedAt: summary.invitedAt,
                                endedAt: summary.endedAt,
                                reason: summary.reason,
                                starter,
                            }),
                        );
                        this._indexSystemMessage(channel, posted);
                    } catch (e: any) {
                        this.logger.warn(`[call→chat] failed to post missed call card for ${summary.callId}: ${e?.message ?? e}`);
                    }
                },
                onCallEnded: async (summary: {
                    callId: string;
                    lobbyName: string;
                    callerId: string;
                    callerName?: string;
                    startedAt?: number;
                    endedAt: number;
                    durationMs?: number;
                    participantClientIds: string[];
                }) => {
                    const chatService: any = this.services?.get?.('chat');
                    if (!chatService?.postSystemMessage) return;

                    // One shared rule rather than a second local copy — see
                    // realtime-modules/call/lobbyChannel. A lobby that maps to
                    // no channel (an ad-hoc lobby with no conversation behind
                    // it) has nowhere to post, which is an answer, not an error.
                    // A document call's lobby is the document's UUID, which the
                    // shared rule does not know; channelForCallCard adds it.
                    const channel = channelForCallCard(summary.lobbyName, channelForLobby);
                    if (!channel) {
                        this.logger.info(`[call→chat] no conversation for lobby ${summary.lobbyName}; call ${summary.callId} leaves no card`);
                        return;
                    }

                    // Whether it was recorded is platform-api's decision, made
                    // when the session was created; ask for it now so the card
                    // can say why there is no recording. Best-effort with a
                    // short timeout — absent means the card says nothing.
                    const recordingFields = callCardRecordingFields(
                        await fetchRecordingDecision(summary.lobbyName),
                    );

                    const byUser = resolveCallParticipants(summary.participantClientIds);

                    // A DM invite carries `callerName`; a room's
                    // participant-state envelope does not, so fall back to the
                    // same directory the participant faces are resolved from.
                    // Never the raw id — "dev-hank started a call" names
                    // someone by their key.
                    const starter = summary.callerName
                        || byUser.get(summary.callerId)?.displayName
                        || undefined;
                    // The live card, wherever it was posted: this node, a peer
                    // (Redis), or — when neither remembers — the channel's own
                    // recent history.
                    let ref = await callCardIndex.lookup(summary.callId);
                    if (!ref && typeof chatService.getChannelHistory === 'function') {
                        try {
                            const history = await chatService.getChannelHistory(channel, 200);
                            const messageId = findCallCard(history ?? [], summary.callId);
                            if (messageId) ref = { channel, messageId };
                        } catch { /* fall through to a fresh card */ }
                    }
                    // Whoever the live card named plus whoever still resolves
                    // now: a socket that closed before the end no longer maps
                    // to a person, and the record must not lose them for it.
                    const participants = unionParticipants(ref?.participants, Array.from(byUser.values()));
                    const patch = endedCallPatch({
                        endedAt: summary.endedAt,
                        durationMs: summary.durationMs,
                        participants,
                        recordingFields,
                    });
                    try {
                        if (ref && typeof chatService.updateSystemMessage === 'function') {
                            const updated = await chatService.updateSystemMessage(ref.channel, ref.messageId, {
                                message: callCardText('live', starter),
                                metadata: patch,
                            });
                            if (updated) {
                                await callCardIndex.forget(summary.callId);
                                return;
                            }
                            this.logger.warn(`[call→chat] live card ${ref.messageId} for ${summary.callId} could not be updated; posting the record instead`);
                        }
                        // No live card (a call answered before this shipped, or a
                        // start this cluster never saw): the record stands alone.
                        const posted = await chatService.postSystemMessage(
                            channel,
                            callCardText('live', starter),
                            {
                                kind: 'call',
                                callId: summary.callId,
                                lobbyName: summary.lobbyName,
                                ...(typeof summary.startedAt === 'number'
                                    ? { startedAt: new Date(summary.startedAt).toISOString() }
                                    : {}),
                                ...patch,
                                displayName: starter,
                            },
                        );
                        this._indexSystemMessage(channel, posted);
                        await callCardIndex.forget(summary.callId);
                    } catch (e: any) {
                        // Recording a call must never break ending one.
                        this.logger.warn(
                            `[call→chat] failed to post call record for ${summary.callId}: ${e?.message ?? e}`,
                        );
                    }
                },
                recordCallAction: (action: string, targetKind: 'targeted' | 'broadcast') => {
                    // Prom shadow counter (bounded label cardinality enforced
                    // at registration time in src/observability/metrics.ts).
                    try {
                        if (promMetrics && typeof promMetrics.recordCallAction === 'function') {
                            promMetrics.recordCallAction(action, targetKind);
                        }
                    } catch (_e) { /* metrics are optional */ }
                    // Legacy CloudWatch path — best-effort.
                    if (callMetricsCollector && typeof callMetricsCollector.recordMetric === 'function') {
                        try {
                            callMetricsCollector.recordMetric(`Call.${targetKind}.${action}`, 1);
                        } catch (_e) { /* fail open */ }
                    }
                },
            },
        });
        this.services.set('call', callService);
        this.logger.info('✅ Call service initialized');

        // Room service — slug-addressed occupancy + index stream. Wires
        // the same Redis pub/sub bridge used by CallService for cross-
        // node fan-out, and a Redis-backed state store (mirrors
        // CallService's RedisCallStateStore pattern). Membership ingress
        // for W3 rides on CallService for `room:*` lobbies — the bridge
        // call lives in CallService.handleCallEvent and is documented
        // there. Long-term: platform-api will POST to a HMAC-signed
        // /internal/rooms/event endpoint so room membership is
        // independent of the call signaling path.
        const roomPubSubBridge = this.pubSub ? {
            publish: (topic: string, payload: string) => this.pubSub!.publish(topic, payload),
            subscribe: (topic: string, handler: (payload: string) => void) => {
                const subId = this.pubSub!.subscribe(topic, (_topic: string, payload: unknown) => {
                    handler(typeof payload === 'string' ? payload : String(payload));
                });
                return () => {
                    try { this.pubSub!.unsubscribe(subId); } catch { /* */ }
                };
            },
        } : undefined;
        let roomStateStore: any = null;
        if (this.redisPublisher) {
            try {
                roomStateStore = new RedisRoomStateStore(this.redisPublisher);
            } catch (e: any) {
                this.logger.warn(`[RoomService] RedisRoomStateStore init failed: ${e?.message ?? e} — falling back to in-memory only`);
            }
        }
        const roomService = new RoomService({
            messageRouter: this.messageRouter,
            logger: this.logger,
            stateStore: roomStateStore,
            crossNodePubSub: roomPubSubBridge,
            nodeId: this.nodeManager?.nodeId,
            config: {},
        });
        // NFR #176: join/leave act as the socket's identity, not a payload userId.
        guardRoomIdentity(roomService as any);
        this.services.set('room', roomService);
        // CallService → RoomService bridge: when a participant-state /
        // user-status envelope arrives for a `room:*` lobby, mirror
        // membership into RoomService. This is the W3 fallback for
        // membership ingress (platform-api → gateway HTTP HMAC is the
        // long-term path). The wiring lives on the call service so
        // RoomService stays free of any CallService coupling.
        try {
            if (typeof (callService as any).setRoomBridge === 'function') {
                (callService as any).setRoomBridge({
                    handleMemberJoined: (slug: string, userId: string, clientId: string, participantId: string, displayName: string) =>
                        roomService.handleMemberJoined(slug, userId, clientId, participantId, displayName),
                    handleMemberLeft: (slug: string, userId: string, clientId: string) =>
                        roomService.handleMemberLeft(slug, userId, clientId),
                });
            }
        } catch (e: any) {
            this.logger.warn(`[RoomService] call→room bridge wiring failed: ${e?.message ?? e}`);
        }
        this.logger.info('✅ Room service initialized');

        // Notification service — user-scoped app-level inbox (the server half
        // of realtime-modules useNotifications). Redis-backed (sorted set per
        // user, capped + 30-day TTL — the activity-feed recent-window
        // precedent); degrades to live-delivery-only when Redis is absent.
        // Registered unconditionally like call/room so the validator's
        // 'notification' allow-list entry always has a handler.
        const notificationService = new NotificationService({
            messageRouter: this.messageRouter,
            logger: this.logger,
            redisClient: this.redisPublisher,
            // realtime-modules 0.147: both hooks are required. See
            // realtime-fanout/notification/access.ts for the principal and
            // tenant rules (own inbox only; another org's records withheld).
            authorize: createNotificationAuthorize(this.messageRouter as any),
            admit: createNotificationAdmit(this.messageRouter as any),
        });
        this.services.set('notification', notificationService);
        this.logger.info('✅ Notification service initialized');

        // Generic channel-subscribe multiplexer. Handles the
        // {service:'subscribe', action:'subscribe'|'unsubscribe', channel}
        // frames emitted by realtime-modules useWebSocket (subscribe()/
        // unsubscribe() helpers + autoResubscribe-on-reconnect). Routes raw
        // channel subscriptions through MessageRouter.subscribeToChannel /
        // unsubscribeFromChannel behind the SAME enforceChannelPermission
        // authz interceptor every feature service uses. Closes the
        // contract-ahead-of-server gap (previously SERVICE_NOT_ENABLED).
        // Gated like the feature services so operators can drop it via
        // ENABLED_SERVICES; 'subscribe' is in the in-code default list.
        if (config.server.enabledServices.includes('subscribe')) {
            const subscribeService = new SubscribeService({
                messageRouter: this.messageRouter,
                logger: this.logger,
                metricsCollector: this.metricsCollector,
            });
            this.services.set('subscribe', subscribeService);
            this.logger.info('✅ Subscribe (channel multiplexer) service initialized');
        }

        // Activity service — gateway wires the Redis history-store adapter
        // (preserves `activity:history:<channelId>` key shape + LPUSH/LTRIM/EXPIRE
        // TTL behaviour) and registers the EC durable-publish path via
        // `setEventCatalog(...)` once the catalog finishes startup.
        const activityHistoryStore = new RedisActivityHistoryStore({
            redisClient: this.redisPublisher,
            logger: this.logger,
        });
        // NFR #176: subscribe beyond the caller's feed and getHistory are gated.
        // NFR #195: relayed pipeline events are never broadcast; one history entry per person.
        // Package 17: the feed is per tenant (`org:<orgId>:activity`), detail ≤ 4 KB.
        const activityService = buildActivityService({
            messageRouter: this.messageRouter,
            logger: this.logger,
            metricsCollector: this.metricsCollector,
            historyStore: activityHistoryStore,
            claimOnce: createOnceClaimer(this.redisPublisher as any),
        });
        this.services.set('activity', activityService);
        this.logger.info('✅ Activity service initialized');

        // Document events service — WS subscribe/unsubscribe surface.
        // Persistence stays gateway-side (frontend wizard, DDB repo,
        // validation, bulk-import).
        // NFR #149: subscribe is decided by platform-api's `document:read` first.
        const docEventsService = guardDocumentEvents(new DocumentEventsService({
            messageRouter: this.messageRouter,
            logger: this.logger,
            metricsCollector: this.metricsCollector,
        }), this.logger, this.metricsCollector);
        this.services.set('document-events', docEventsService);
        this.logger.info('✅ Document events service initialized');

        // Documents four-pane (PLAN §2.4): `doc-work:<id>` / `doc-work-scope:<scope>`
        // id-only signals from platform-api. Subscribing needs read access to the
        // document (the CRDT channels' rule); fan-out rides subscribeToChannel.
        this.services.set('doc-work', new DocWorkService({
            messageRouter: this.messageRouter,
            logger: this.logger,
            metricsCollector: this.metricsCollector,
        }));
        this.logger.info('✅ Doc-work signal service initialized');

        if (process.env.ACTIVE_NOW_WORK_GRAPH_ENABLED === 'true') {
            const secret = (process.env.WORK_GRAPH_CURSOR_SECRET || process.env.SERVICE_AUTH_SECRET || '').trim();
            if (Buffer.byteLength(secret, 'utf8') < 32) {
                throw new Error('WORK_GRAPH_CURSOR_SECRET (or SERVICE_AUTH_SECRET) must contain at least 32 bytes');
            }
            const platform = new PlatformWorkGraphClient({
                platformApiUrl: process.env.PLATFORM_API_URL || 'http://platform-api:3001',
                serviceAuthSecret: (process.env.SERVICE_AUTH_SECRET || '').trim(),
                serviceId: process.env.SERVICE_AUTH_SERVICE_ID || 'realtime-examples',
                // Replay on platform's projection-changed signal instead of a
                // 500 ms authorize+replay poll per open panel. Redis-free dev
                // (no pubSub) keeps the poll.
                ...(this.pubSub ? { changes: new PubSubProjectionChanges(this.pubSub) } : {}),
            });
            if (!(process.env.SERVICE_AUTH_SECRET || '').trim()) {
                throw new Error('SERVICE_AUTH_SECRET is required for the work graph gateway boundary');
            }
            const cacheUrl = process.env.REDIS_CACHE_URL?.trim();
            const viewBaseCache = cacheUrl
                ? redis.createClient({
                    url: cacheUrl,
                    socket: { reconnectStrategy: (retries: number) => Math.min(250 * 2 ** retries, 10_000) },
                })
                : null;
            if (viewBaseCache) {
                let lastWarn = 0;
                viewBaseCache.on('error', (err: Error) => {
                    // A reconnect loop reports every attempt; one line per 30 s is enough.
                    if (Date.now() - lastWarn < 30_000) return;
                    lastWarn = Date.now();
                    this.logger.warn('[work-graph] cache Redis error; view bases read as misses', { error: err.message });
                });
                viewBaseCache.connect().catch((err: Error) => {
                    this.logger.warn('[work-graph] cache Redis connect failed', { error: err.message });
                });
            }
            const workGraph = new WorkGraphSubscriptionService({
                cursorCodec: new WorkGraphCursorCodec({ secret }),
                enabled: true,
                authorization: platform,
                source: platform,
                resolveViewer: (clientId) => {
                    const context = this.connections.get(clientId)?.metadata?.userContext;
                    return context?.userId && context?.orgId
                        ? { viewerId: context.userId, organizationId: context.orgId, conversationIds: [] }
                        : null;
                },
                transport: { send: (clientId, frame) => this.sendToClient(clientId, frame) },
                // NFR #85: the snapshot's view, published by any platform
                // replica, read by whichever gateway replica holds the socket.
                // NFR #88: they live in the allkeys-lru cache Redis when the
                // chart runs one (REDIS_CACHE_URL); else the main Redis.
                viewBases: {
                    get: (key) => {
                        if (viewBaseCache) return viewBaseCache.isReady ? viewBaseCache.get(key) : Promise.resolve(null);
                        return this.redisConnected && this.redisPublisher
                            ? this.redisPublisher.get(key)
                            : Promise.resolve(null);
                    },
                },
                logger: {
                    warn: (message, fields) => this.logger.warn(message, fields),
                    error: (message, fields) => this.logger.error(message, fields),
                },
            });
            // NFR #153: a node presence channel with the `graph` rule is
            // decided by the graph's own grant — this socket holds an
            // authorized stream of that person's activity.
            const graphRule = (_ctx: any, personId: string, clientId?: string): boolean =>
                !!clientId && workGraph.grantsPerson(clientId, personId);
            // NFR #172: a run subscribe is decided on the graph this socket has open.
            (require('./pipeline-bridge/run-access') as typeof import('./pipeline-bridge/run-access'))
                .setRunGraphScopes((clientId: string) => workGraph.graphScopesFor(clientId));
            const nodeAccess = getWorkNodePresenceAccess();
            if (nodeAccess) nodeAccess.deps.graph = graphRule;
            else setWorkNodePresenceAccess(new WorkNodePresenceAccess({ documents: getDocumentPresenceAccess, runs: () => null, graph: graphRule }));
            // NFR #21: the 1 s tick re-checks only streams whose safety time
            // (60 s + jitter) or grant expiry has come; a platform access
            // signal re-checks the streams it names at once; a pub/sub
            // reconnect re-checks everything, since signals may have been lost.
            const revalidation = setInterval(() => { void workGraph.revalidateDue(); }, 1_000);
            revalidation.unref?.();
            const unsubscribeAccess = this.pubSub
                ? new PubSubAccessChanges(this.pubSub).subscribe((change) => {
                    // NFR #196: a run the change newly shows was refused a moment ago.
                    (require('./pipeline-bridge/run-access') as typeof import('./pipeline-bridge/run-access'))
                        .getRunChannelAuthorizer()?.forgetRefusals();
                    void workGraph.revalidateMatching(change);
                })
                : null;
            const onPubSubReady = ({ role }: { role: string }) => {
                if (role === 'subscriber') void workGraph.revalidateAll();
            };
            this.pubSub?.on('client-ready', onPubSubReady);
            // The durable record of each projection change: drained here and
            // re-broadcast to every replica, so a lost Redis signal is
            // redelivered instead of waiting for the safety poll.
            const queueUrl = (process.env.MESSAGE_QUEUE_URL || '').trim();
            const pubSub = this.pubSub;
            const projectionConsumer = queueUrl && pubSub
                && (process.env.WORK_GRAPH_PROJECTION_CONSUMER || '').trim() !== 'off'
                ? startProjectionChangedConsumer({
                    queueServiceUrl: queueUrl,
                    broadcast: ({ organizationId, actorId, day, revision }) =>
                        pubSub.publish(WORK_GRAPH_PROJECTION_CHANGED_TOPIC, { organizationId, actorId, day, revision }),
                    ...((process.env.MQ_SERVICE_AUTH_SECRET || '').trim() ? {
                        serviceAuth: {
                            secret: process.env.MQ_SERVICE_AUTH_SECRET!,
                            serviceId: (process.env.SERVICE_AUTH_SERVICE_ID || '').trim() || 'realtime-examples',
                        },
                    } : {}),
                    logger: {
                        info: (message) => this.logger.info(message),
                        warn: (message, fields) => this.logger.warn(message, fields),
                    },
                })
                : null;
            if (!projectionConsumer) {
                this.logger.info('[work-graph] projection-changed queue not drained (needs MESSAGE_QUEUE_URL and Redis pub/sub)');
            }
            const service = Object.assign(workGraph, {
                shutdown: async () => {
                    await projectionConsumer?.stop();
                    clearInterval(revalidation);
                    unsubscribeAccess?.();
                    this.pubSub?.off('client-ready', onPubSubReady);
                    await workGraph.setEnabled(false);
                    try { await viewBaseCache?.quit(); } catch (_e) { /* already closed */ }
                },
            });
            this.services.set('work-graph', service);
            this.logger.info('✅ Active now work graph service initialized');
        }

        // File-upload service — gateway-native upload lifecycle. Closes the
        // long-standing gap where useFileUpload was a beta hook with no
        // server (MessageValidator rejected `fileupload` frames as
        // SERVICE_NOT_ENABLED). WS verbs request-upload/complete/cancel; the
        // byte transfer rides PUT/GET /api/uploads/:id (browser bearer auth,
        // wired in setupHttpServer). Blob bytes live on a filesystem dir
        // (FILEUPLOAD_BLOB_DIR) — NO cloud SDK, mirroring platform-api's
        // IMAGE_BLOB_STORE=fs precedent — with DDB `file-uploads` metadata.
        // Tenant lives in the upload id, not beside it. `mintContentKey`
        // returns `<tenant>|<uuid>`, which becomes the DDB partition key, the
        // blob key and the URL segment — so a lookup for the wrong tenant is
        // a different partition and cannot return another tenant's object.
        // An org-less principal gets the reserved `~` namespace rather than
        // being folded into a shared default bucket, which is the exact
        // cross-tenant leak this convention exists to prevent.
        const tenantForClient = (clientId: string): ReturnType<typeof tenantOf> => {
            const data = this.messageRouter.getClientData?.(clientId);
            const orgId = data?.userContext?.orgId ?? null;
            try {
                return tenantOf(orgId);
            } catch {
                // A claim that cannot be a tenant component (contains the
                // delimiter, or claims the reserved namespace) is REFUSED, not
                // escaped — an escape scheme is one more thing to implement
                // inconsistently on the parse side. Fall back to the org-less
                // namespace so the upload is isolated rather than mis-filed.
                return tenantOf(null);
            }
        };
        const fileUploadService = new FileUploadService({
            messageRouter: this.messageRouter,
            logger: this.logger,
            metricsCollector: this.metricsCollector,
            blobStore: new TenantScopedBlobStore(),
            metadataRepo: new FileUploadMetadataRepository(),
            mintUploadId: (clientId: string) => mintContentKey(tenantForClient(clientId)),
        });
        this.services.set('fileupload', fileUploadService);

        // ---- observable transfers -------------------------------------------
        // The WS service knows WHO is uploading into WHICH channel but never
        // sees a byte; the HTTP route sees every byte but knows nothing about
        // an audience. distributed-core's TransferRegistry is the join, and
        // more importantly it is the throttle: a 25 MiB upload over a fast
        // link produces hundreds of socket reads per second, and forwarding
        // each one to every subscriber is a self-inflicted broadcast storm.
        // The registry coalesces to ~2% steps / 250ms while guaranteeing the
        // first and last update always go out.
        const transferRegistry = new TransferRegistry();
        transferRegistry.subscribe((snapshot) => {
            fileUploadService.publishProgress(snapshot.transferId, snapshot.transferred);
        });
        this._transferRegistry = transferRegistry;

        // Stash the HTTP-route deps so setupHttpServer's PUT/GET handlers
        // share the SAME blob store + metadata repo + cap as the WS service.
        this._fileUploadRouteDeps = {
            blobStore: fileUploadService.blobStore,
            metadataRepo: fileUploadService.metadataRepo,
            maxBytes: fileUploadService.maxBytes,
            logger: this.logger,
            onProgress: (uploadId: string, transferred: number): void => {
                // First byte of a transfer the registry has not seen: adopt
                // the WS service's record of who/where/what so observers get
                // attribution rather than an anonymous bar.
                if (!transferRegistry.get(uploadId)) {
                    const described = fileUploadService.describeTransfer(uploadId);
                    if (!described) return;
                    transferRegistry.begin({
                        transferId: uploadId,
                        scope: described.channel,
                        actor: described.actor,
                        name: described.filename,
                        size: described.size,
                        ...(described.contentType ? { contentType: described.contentType } : {}),
                    });
                }
                transferRegistry.advance(uploadId, transferred);
            },
            onSettled: (uploadId: string, phase: 'failed', error: string): void => {
                transferRegistry.settle(uploadId, phase, { error });
                fileUploadService.publishSettled(uploadId, phase, error);
            },
            // Channel-membership predicate for the GET download authz check:
            // a caller who isn't the uploader may still download a
            // channel-shared asset IF they're a current member of that
            // channel. Resolve local subscribers → userIds. (Local-node scope:
            // a download from a node where the user has no live subscriber
            // falls back to uploader-only — acceptable, the asset is also
            // re-broadcast on complete so members generally hold a live socket.)
            isChannelMember: (userId: string, channel: string): boolean => {
                if (!userId || !channel) return false;
                const clientIds = this.messageRouter.getChannelClients(channel);
                for (const cid of clientIds) {
                    if (this.messageRouter.getUserIdForClient(cid) === userId) return true;
                }
                return false;
            },
        };
        this.logger.info('✅ File-upload service initialized');

        // Phase 1: a local EventEmitter acts as the pipeline event source.
        this.pipelineEventSource = new EventEmitter();

        // GAP-3 fix: MQ EventBusSubscriber is the default durable transport.
        //
        // Priority:
        //   1. PIPELINE_EVENT_BUS_URL set → use MQ (durable, 14-day retention, at-least-once)
        //   2. MESSAGE_QUEUE_URL set      → derive MQ URL and use it (same path)
        //   3. PIPELINE_USE_REDIS_RELAY=true explicitly → Redis pub/sub (dev/legacy only)
        //   4. None of the above         → Redis pub/sub with a loud startup warning
        //
        // Operators running without MQ should set PIPELINE_USE_REDIS_RELAY=true to
        // acknowledge the zero-durability trade-off explicitly. Leaving all three
        // vars unset also falls back to Redis but emits a warn on every boot.
        const pipelineEventBusUrl =
            (process.env.PIPELINE_EVENT_BUS_URL || '').trim() ||
            (process.env.MESSAGE_QUEUE_URL || '').trim() ||
            '';

        const mqActive = Boolean(pipelineEventBusUrl);

        // NFR #63: MQ hands each event to ONE replica; republish it to the
        // others over dc pub/sub so every replica hears every event (each then
        // delivers to its own sockets, and the replica holding a run's ledger
        // entry publishes its work event). PIPELINE_MQ_CLUSTER_FANOUT=off
        // restores the single-consumer path.
        let mqFanout: ReturnType<typeof startMqClusterFanout> | null = null;
        if (mqActive && this.pubSub && this.nodeManager?.nodeId
            && (process.env.PIPELINE_MQ_CLUSTER_FANOUT || '').trim() !== 'off') {
            try {
                mqFanout = startMqClusterFanout({
                    eventSource: this.pipelineEventSource,
                    pubSub: this.pubSub as any,
                    localNodeId: this.nodeManager.nodeId,
                    logger: this.logger,
                });
                this._pipelineMqFanout = mqFanout;
                this.logger.info('[pipeline] MQ cluster fan-out on (dc pub/sub)');
            } catch (err: any) {
                this.logger.warn('[pipeline] MQ cluster fan-out failed to start; MQ events keep cluster sends', { error: err?.message });
            }
        }

        if (mqActive) {
            try {
                this._pipelineEventBusSubscriber = startEventBusSubscriber({
                    eventSource: mqFanout ? mqFanout.ingress : this.pipelineEventSource,
                    queueServiceUrl: pipelineEventBusUrl,
                    logger: this.logger,
                });
                this.logger.info(
                    `[pipeline] MQ event-bus subscriber started (durable) against ${pipelineEventBusUrl}`,
                );
            } catch (err: any) {
                this.logger.warn(
                    '[pipeline] event-bus subscriber failed to start',
                    { error: err && err.message },
                );
            }
        } else {
            this.logger.info(
                '[pipeline] MQ event-bus subscriber disabled ' +
                '(neither PIPELINE_EVENT_BUS_URL nor MESSAGE_QUEUE_URL is set)',
            );
        }

        // Phase 52 — append-only audit log + env-driven approval allowlist.
        // Both are observational / pluggable so we always construct them; the
        // audit log silently degrades to an in-memory Map when no DDB client
        // is wired (tests), and the authz predicate falls back to NODE_ENV
        // semantics when PIPELINE_APPROVERS is unset.
        // eslint-disable-next-line global-require, @typescript-eslint/no-var-requires
        const { AuditLog } = require('./services/audit-log') as typeof import('./services/audit-log');
        // eslint-disable-next-line global-require, @typescript-eslint/no-var-requires
        const { createDefaultApprovalAuthz } = require('./services/approval-authz') as typeof import('./services/approval-authz');
        // eslint-disable-next-line global-require, @typescript-eslint/no-var-requires
        const { tableName: auditTableName } = require('./lib/ddb-table-name') as typeof import('./lib/ddb-table-name');
        const auditTable = process.env.PIPELINE_AUDIT_LOG_TABLE || auditTableName('pipeline-audit');
        const auditLog = new AuditLog(this.dynamoClient || null, auditTable, { logger: this.logger });
        // F18(b): stash for setupHttpServer's api-routes deps (see _auditLog
        // field doc) — that closure is built in the constructor, well before
        // this method runs, so it must read this off `this` at request time.
        this._auditLog = auditLog;
        const approvalAuthz = createDefaultApprovalAuthz({ logger: this.logger });

        // Pipeline service
        const pipelineService = new PipelineService(
            this.messageRouter,
            this.logger,
            this.metricsCollector,
            {
                eventSource: this.pipelineEventSource,
                auditLog,
                approvalAuthz,
            },
        );
        this.services.set('pipeline', pipelineService);

        // GAP-1 fix: wire pipelineModule → platform-api when PLATFORM_API_URL is set.
        // This connects trigger / cancel / resolveApproval / getRun / getHistory to
        // real platform-api DC PipelineModule over HTTP instead of the dev mocks.
        wirePlatformApiPipelineClient(pipelineService, { logger: this.logger });

        // Active now provenance: bind the authenticated trigger actor to each
        // run, then publish its lifecycle as work events. Attached before the
        // bridge starts so no transition is observed unattributed.
        {
            const workGraphHooks = this.services.get('work-graph-source-hooks') as GatewayWorkGraphSourceHooks | undefined;
            if (workGraphHooks) {
                workGraphHooks.attachPipelineService(pipelineService);
                workGraphHooks.attachPipelineBridge(pipelineService);
            }
        }

        this.logger.info('✅ Pipeline service initialized');

        this.pipelineBridge = new PipelineBridge({
            eventSource: this.pipelineEventSource,
            pipelineService,
            logger: this.logger,
        });
        this.pipelineBridge.start();
        this._wirePipelineRunAccess(pipelineService, this.pipelineBridge);
        // NFR #63: with the fan-out every replica hears every MQ event.
        if (mqFanout) this.pipelineBridge.setDeliveryScope('local');

        // GAP-3 fix: the full Redis relay is opt-in (PIPELINE_USE_REDIS_RELAY=true)
        // or the automatic fallback when no MQ URL is configured.
        // MQ (durable, 14-day retention) is preferred. Redis relay has zero durability.
        const useRedisRelay =
            !mqActive || (process.env.PIPELINE_USE_REDIS_RELAY || '').trim() === 'true';
        // NFR #130: in MQ-only mode the relay still runs as the HOT lane —
        // exactly the events platform-api keeps off MQ (event-catalog
        // isPipelineHotLaneEvent: checkpoints, heartbeats, step context
        // patches, pipeline:llm:* token streams, over-cap bodies). The lanes
        // are disjoint, so nothing is delivered twice; the bridge's id dedupe
        // (NFR #35) still covers any overlap.
        const relayLane: 'all' | 'hot' = useRedisRelay ? 'all' : 'hot';

        if (useRedisRelay && !mqActive) {
            this.logger.warn(
                '[pipeline] WARN: Redis pub/sub relay is the active pipeline transport. ' +
                'Events have zero durability — missed events after a crash are lost permanently. ' +
                'Set MESSAGE_QUEUE_URL or PIPELINE_EVENT_BUS_URL to enable the durable MQ path, ' +
                'or set PIPELINE_USE_REDIS_RELAY=true to silence this warning.',
            );
        } else if (useRedisRelay) {
            this.logger.info(
                '[pipeline] Redis pipeline-relay started alongside MQ (PIPELINE_USE_REDIS_RELAY=true)',
            );
        } else {
            this.logger.info(
                '[pipeline] MQ is the durable lane (run/step lifecycle, approvals); Redis hot lane carries checkpoints, heartbeats, context patches and LLM token streams',
            );
        }
        const darkIfNoHotLane = 'pipeline checkpoints, step heartbeats, context patches and LLM token streams will not reach browsers';
        try {
            // eslint-disable-next-line global-require
            const pipelineRelay = require('./pipeline-relay');
            const relayStarted: Promise<{ stop: () => Promise<void> }> = pipelineRelay.start({
                eventSource: this.pipelineEventSource,
                redisUrl: config.redis.url,
                logger: this.logger,
                lane: relayLane,
            });
            this._pipelineRelayStop = relayStarted;
            // NFR #58: every replica pattern-subscribes, so every replica
            // hears every relayed event; each is tagged for local delivery.
            // With the full relay, an MQ-consumed copy arrives on the one
            // consuming replica and is deduped against its Redis copy by
            // event id (#35), so MQ copies go local too. A relay that fails
            // keeps cluster delivery.
            const bridge = this.pipelineBridge;
            relayStarted.then(
                () => {
                    this.logger.info(`✅ Pipeline relay started (lane=${relayLane})`);
                    if (relayLane === 'all') bridge?.setDeliveryScope('local');
                },
                (err: any) => {
                    this.logger.warn(`[pipeline] relay (lane=${relayLane}) failed to subscribe; ${relayLane === 'hot' ? darkIfNoHotLane : 'WS pipeline events ride MQ only'}`, {
                        error: err && err.message,
                    });
                },
            );
        } catch (err: any) {
            this.logger.warn(`[pipeline] relay start failed; ${relayLane === 'hot' ? darkIfNoHotLane : 'WS pipeline events will not flow'}`, {
                error: err && err.message,
            });
        }

        // Live-caption relay: the live-captions sidecar publishes one
        // JSON line per transcribed utterance on `captions:<channelArn>`;
        // the relay fans each onto the SAME-named WS channel as
        // `{type:'caption'}` frames. Clients opt in via the generic
        // subscribe service. Disable with CAPTIONS_RELAY=false.
        if (process.env.CAPTIONS_RELAY !== 'false') {
            try {
                // eslint-disable-next-line global-require
                const captionRelay = require('./caption-relay');
                this._captionRelayStop = captionRelay.start({
                    messageRouter: this.messageRouter,
                    redisUrl: config.redis.url,
                    logger: this.logger,
                });
                this.logger.info('✅ Caption relay started');
            } catch (err: any) {
                this.logger.warn('[captions] relay start failed; live captions will not flow', {
                    error: err && err.message,
                });
            }
        }

        if (this.httpServer) {
            this.httpServer.pipelineEventSource = this.pipelineEventSource;
        }
        this.logger.info('✅ Pipeline bridge started (Phase 1 stub — EventEmitter source)');
    }

    setupHttpServer(): void {
        const MIME_TYPES: Record<string, string> = {
            '.html': 'text/html',
            '.js': 'application/javascript',
            '.css': 'text/css',
            '.json': 'application/json',
            '.png': 'image/png',
            '.jpg': 'image/jpeg',
            '.svg': 'image/svg+xml',
            '.ico': 'image/x-icon',
            '.woff': 'font/woff',
            '.woff2': 'font/woff2',
            '.map': 'application/json',
        };

        const publicDir = path.join(__dirname, 'public');

        this.httpServer = http.createServer((req: any, res: any) => {
            const urlPathOnly = (req.url || '').split('?')[0];
            applySecurityHeaders(req, res);
            const _httpStartMs = Date.now();
            const _origResEnd = res.end.bind(res);
            res.end = (...args: any[]) => {
                try { promMetrics.recordHttpDuration(urlPathOnly, req.method || 'GET', res.statusCode || 200, Date.now() - _httpStartMs); } catch (_) { /* fail open */ }
                return _origResEnd(...args);
            };

            if (req.url === '/health' && req.method === 'GET') {
                this.handleHealthCheck(req, res);
            } else if (req.url === '/ready' && req.method === 'GET') {
                // Kubernetes-style readiness probe (PR-W1.5 follow-up).
                // O(1) memory lookup — does NOT issue Redis/DDB/peer RPCs.
                // The ALB target group polls this; /health remains the
                // liveness-style deep-check probe.
                this.handleReadinessProbe(req, res);
            } else if (req.url === '/livez' && req.method === 'GET') {
                // EKS finding #3 — process-only liveness probe. NEVER checks
                // dependencies: a Redis/DDB outage must mark pods unready
                // (/health 503), not get every pod SIGTERM-restarted by the
                // kubelet. Always 200 when the event loop can run this
                // handler. See src/observability/liveness.ts.
                if (!this._livenessHandler) {
                    this._livenessHandler = createLivenessHandler();
                }
                this._livenessHandler(req, res);
            } else if (req.url === '/cluster' && req.method === 'GET') {
                this.handleClusterInfo(req, res);
            } else if (req.url === '/stats' && req.method === 'GET') {
                this.handleStats(req, res);
            } else if (req.url === '/metrics' && req.method === 'GET') {
                // Prometheus exposition (text/plain). Pre-registered series
                // (room_member_joined_total, room_member_left_total,
                // room_active_count) always render even with no traffic so
                // scrape-time assertions can rely on the schema. Legacy JSON
                // payload moved to /metrics/json for backward-compat dashboards.
                res.writeHead(200, { 'Content-Type': 'text/plain; version=0.0.4; charset=utf-8' });
                res.end(promMetrics.renderPrometheusText());
            } else if (req.url === '/metrics/json' && req.method === 'GET') {
                this.handleMetrics(req, res);
            } else if (req.url === '/internal/metrics' && req.method === 'GET') {
                res.writeHead(200, { 'Content-Type': 'text/plain; version=0.0.4; charset=utf-8' });
                res.end(promMetrics.renderPrometheusText());
            } else if (req.url === '/internal/postmortem' && req.method === 'GET') {
                // Gate behind the fail-closed service-auth guard (X-Service-Auth
                // request-bound HMAC envelope: audience 'realtime-gateway', the
                // method, the exact path-and-query and the body; body-only
                // envelopes are refused). When SERVICE_AUTH_SECRET is unset the guard
                // FAILS CLOSED (503) unless SERVICE_AUTH_DEV_OPEN=true is set —
                // a missing secret no longer silently exposes the postmortem
                // dump. Wrapper is re-built per request because secret/
                // allowedServices are read from process.env at call time (ops
                // can flip env without restart).
                const allowedRaw = process.env.SERVICE_AUTH_ALLOWED_SERVICES?.trim();
                const allowedServices = allowedRaw
                    ? allowedRaw.split(',').map((s) => s.trim()).filter(Boolean)
                    : ['orchestrator', 'orgiq-middleware'];
                const guarded = guardServiceAuthRawHttp(
                    (gReq, gRes) => handlePostmortem(gReq, gRes, { logger: this.logger }),
                    {
                        allowedServices,
                        logger: this.logger,
                    },
                );
                guarded(req, res);
            } else if (isNotifyRoute(req.method, urlPathOnly)) {
                // POST /api/notify — authed producer surface for the
                // notification service. Service-to-service auth (X-Service-Auth
                // request-bound HMAC envelope, audience 'realtime-gateway') via
                // the fail-closed guard: no secret + no
                // SERVICE_AUTH_DEV_OPEN=true → 503, so a missing secret can't
                // silently open the push-notification surface (a phishing
                // vector — the body's action/payload are bounded in
                // notify-route.ts regardless). platform-api / operators push
                // notifications here; in-process producers should call
                // NotificationService.notifyUser directly.
                const allowedRaw = process.env.SERVICE_AUTH_ALLOWED_SERVICES?.trim();
                const allowedServices = allowedRaw
                    ? allowedRaw.split(',').map((s) => s.trim()).filter(Boolean)
                    : ['orchestrator', 'orgiq-middleware', 'platform-api'];
                const notificationService = this.services && this.services.get
                    ? this.services.get('notification')
                    : null;
                const guarded = guardServiceAuthRawHttp(
                    (gReq, gRes) => handleNotifyRoute(gReq, gRes, {
                        service: notificationService as any,
                        logger: this.logger,
                    }),
                    {
                        allowedServices,
                        logger: this.logger,
                    },
                );
                guarded(req, res);
            } else if (req.method === 'POST' && urlPathOnly.startsWith('/hooks/pipeline/')) {
                this.handlePipelineWebhook(req, res, urlPathOnly);
            } else if ((req.method === 'GET' || req.method === 'OPTIONS') && urlPathOnly.startsWith('/api/presence/channel/')) {
                // Browser-facing presence snapshot — eliminates the
                // WS-subscribe race that hid peers on first tab load.
                // Bearer-token auth (Cognito ID token, same as WS upgrade);
                // the dispatcher's HMAC service-auth path doesn't apply
                // here because the caller is a browser, not a service.
                // Returns the same registry+in-memory union the
                // WS `presence:subscribed` reply ships, so the client
                // can reuse the same merge code on either path.
                this.handlePresenceChannelSnapshot(req, res, urlPathOnly);
            } else if ((req.method === 'GET' || req.method === 'OPTIONS') && urlPathOnly === '/api/chat/conversations') {
                // Browser-facing DM conversations inbox (bearer JWT,
                // self-scoped). Distinct from the HMAC'd /api/chat/:channel
                // dispatcher family.
                this.handleChatConversations(req, res);
            } else if ((req.method === 'POST' || req.method === 'OPTIONS') && urlPathOnly === '/api/chat/dm-groups') {
                // Open a DM with these people; records a hashed group's
                // members (bearer JWT, the caller is always a member).
                this.handleCreateDmGroup(req, res);
            } else if (
                (req.method === 'PATCH' || req.method === 'OPTIONS')
                && urlPathOnly.startsWith('/api/chat/conversations/')
            ) {
                // The same inbox, one row: this person's own pin / mute /
                // mark-unread for a channel. Self-scoped like the GET — the
                // userId is the authenticated subject, never the path.
                this.handleChatConversationState(req, res, urlPathOnly);
            } else if (
                (req.method === 'GET' || req.method === 'POST' || req.method === 'DELETE' || req.method === 'OPTIONS')
                && urlPathOnly === '/api/chat/pins'
            ) {
                // Pinned messages, per channel. Browser-facing (bearer JWT),
                // authorized the same way chat history is: anyone in a DM can
                // pin in it, anyone logged in can pin in a named channel.
                this.handleChatPins(req, res);
            } else if ((req.method === 'GET' || req.method === 'OPTIONS') && urlPathOnly.startsWith('/api/chat/channel/')) {
                // Browser-facing chat history with dm-membership authz.
                this.handleChatChannelHistorySnapshot(req, res, urlPathOnly);
            } else if ((req.method === 'GET' || req.method === 'OPTIONS') && urlPathOnly === '/api/calls/active') {
                // Resume-call-on-refresh data source. Browser-facing
                // (bearer JWT, not HMAC service-auth) and strictly
                // scoped to the authed user's own active sessions —
                // see resume-route.ts for the wire contract + filter
                // semantics.
                this.handleActiveCallsResume(req, res);
            } else if (
                (req.method === 'PUT' || req.method === 'GET' || req.method === 'OPTIONS') &&
                urlPathOnly.startsWith('/api/uploads/')
            ) {
                // Gateway-native file-upload byte transfer. Browser-facing
                // (bearer JWT, same session model as the WS upgrade — NOT the
                // HMAC service-auth that gates the proxy-client /api/* routes).
                //   PUT /api/uploads/:id — stream body to blob dir (413 over cap)
                //   GET /api/uploads/:id — stream blob back
                // Mounted ahead of the generic /api/ dispatcher so the prefix
                // doesn't fall through to matchApiRoute (which 404s it).
                this.handleUploadRoute(req, res, urlPathOnly);
            } else if (urlPathOnly.startsWith('/api/')) {
                // realtime-modules proxy-client HTTP surface (v0.2.0):
                //   POST /api/channels/:id/messages
                //   GET  /api/presence/:channel
                //   GET  /api/chat/:channel/history
                //   GET  /api/activity/:channel/history
                // matchApiRoute returns null for /api/ paths the dispatcher
                // doesn't handle — fall through to 404 in that case.
                // CORS for the browser callers on this family.
                //
                // These routes were service-to-service only, so they never
                // needed it. `useCapabilities` made them browser-facing: the
                // page is served from the vite origin and the gateway answers
                // on its own port, so without these headers every capability
                // query fails — which the capability gate cannot distinguish
                // from "provisions nothing".
                // Package 17: only an allowlisted Origin is echoed (with
                // credentials); any other gets no CORS grant.
                const apiCors = corsHeadersForRequest(req, this.originPolicy,
                    'GET, POST, PUT, DELETE, OPTIONS',
                    'Authorization, Content-Type, X-Service-Auth, X-Signature');
                for (const [k, v] of Object.entries(apiCors)) res.setHeader(k, v);

                // Answered BEFORE matchApiRoute, not inside it. A preflight is
                // an OPTIONS request and the matcher only knows the real verbs,
                // so matching first 404s every preflight — and it must also
                // land before the HMAC guard, since a preflight carries no
                // Authorization header by definition.
                if ((req.method || '') === 'OPTIONS') {
                    res.writeHead(204);
                    res.end();
                    return;
                }

                const apiMatch = matchApiRoute(req.method || 'GET', urlPathOnly);
                if (apiMatch) {
                    dispatchApiRoute(req, res, apiMatch, {
                        authenticateCapabilityReader: async (request, response) =>
                            (await this._authBrowserRoute(request, response))?.userId ?? null,
                        messageRouter: this.messageRouter,
                        presenceService: this.services && this.services.get
                            ? this.services.get('presence')
                            : null,
                        chatService: this.services && this.services.get
                            ? this.services.get('chat')
                            : null,
                        activityService: this.services && this.services.get
                            ? this.services.get('activity')
                            : null,
                        logger: this.logger,
                        featureFlags: this._featureFlags,
                        // Static-service baseline for capability discovery —
                        // GET /api/capabilities reports enabled:true for a name
                        // matching an ENABLED_SERVICES entry when no CRD config
                        // is registered.
                        enabledServices: config.server.enabledServices,
                        // The registry, not the env list: call, notification
                        // and fileupload are registered unconditionally and
                        // appear in ENABLED_SERVICES for nobody.
                        hasService: (name: string) => !!this.services?.has?.(name),
                        // F18(b): previously omitted entirely, so
                        // enforceRateLimit()/writeAuditLog() in api-routes.ts
                        // always short-circuited (`if (!deps.rateLimiter)
                        // return false`) — no 429s, no audit writes for this
                        // HTTP surface, ever. Reuse the same limiter instance
                        // the WS frame path uses (constructed once on
                        // messageRouter — see F18(a)) rather than standing up
                        // a second one.
                        rateLimiter: this.messageRouter.rateLimiter,
                        auditLog: this._auditLog,
                        // F18(c): always set (constructed in-memory at boot,
                        // swapped for a Redis-backed instance once
                        // initializeRedis() connects) — never rebuilt here
                        // per-request, so it persists dedup state across
                        // requests even when Redis stays down.
                        idempotency: this._idempotencyCache,
                    }).catch((err: any) => {
                        // Stack, not just message: this dispatcher fans out to
                        // every /api/* handler, so "dispatch failed" on its own
                        // names neither the route nor the line.
                        this.logger.error('[api-routes] dispatch failed', {
                            url: req.url,
                            error: err && err.message,
                            stack: err && err.stack,
                        });
                        try {
                            if (!res.headersSent) {
                                res.writeHead(500, { 'Content-Type': 'application/json' });
                                res.end(JSON.stringify({ error: { code: 'INTERNAL_ERROR', message: 'dispatch failed' } }));
                            }
                        } catch (_) { /* connection already closed */ }
                    });
                } else {
                    res.writeHead(404, { 'Content-Type': 'text/plain' });
                    res.end('Not Found');
                }
            } else if (req.method === 'GET') {
                this.serveStatic(req, res, publicDir, MIME_TYPES);
            } else {
                res.writeHead(404, { 'Content-Type': 'text/plain' });
                res.end('Not Found');
            }
        });
    }

    serveStatic(req: any, res: any, publicDir: string, MIME_TYPES: Record<string, string>): void {
        const urlPath = req.url.split('?')[0];
        const safePath = path.normalize(urlPath).replace(/^(\.\.[\/\\])+/, '');
        const filePath = path.join(publicDir, safePath);

        if (!filePath.startsWith(publicDir)) {
            res.writeHead(403, { 'Content-Type': 'text/plain' });
            res.end('Forbidden');
            return;
        }

        fs.stat(filePath, (err: any, stats: any) => {
            if (!err && stats.isFile()) {
                const ext = path.extname(filePath).toLowerCase();
                const contentType = MIME_TYPES[ext] || 'application/octet-stream';

                const cacheControl = ext === '.html'
                    ? 'no-cache, no-store, must-revalidate'
                    : 'public, max-age=31536000, immutable';

                if (ext === '.html') res.setHeader('Content-Security-Policy', STATIC_HTML_CSP);
                res.writeHead(200, {
                    'Content-Type': contentType,
                    'Cache-Control': cacheControl,
                });

                const stream = fs.createReadStream(filePath);
                stream.pipe(res);
                stream.on('error', () => {
                    res.writeHead(500, { 'Content-Type': 'text/plain' });
                    res.end('Internal Server Error');
                });
            } else {
                const indexPath = path.join(publicDir, 'index.html');
                fs.stat(indexPath, (indexErr: any, indexStats: any) => {
                    if (!indexErr && indexStats.isFile()) {
                        res.setHeader('Content-Security-Policy', STATIC_HTML_CSP);
                        res.writeHead(200, {
                            'Content-Type': 'text/html',
                            'Cache-Control': 'no-cache, no-store, must-revalidate',
                        });
                        const stream = fs.createReadStream(indexPath);
                        stream.pipe(res);
                        stream.on('error', () => {
                            res.writeHead(500, { 'Content-Type': 'text/plain' });
                            res.end('Internal Server Error');
                        });
                    } else {
                        res.writeHead(404, { 'Content-Type': 'text/plain' });
                        res.end('Not Found');
                    }
                });
            }
        });
    }

    setupWebSocketServer(): void {
        this.wss = new (WebSocket as any).Server({
            noServer: true,
            // Refuse over-size frames at the socket (close 1009) before they
            // are buffered or parsed. Sized to the largest admitted frame
            // (crdt seedDocument, 8 MiB + envelope); every other message is
            // still held to MAX_PAYLOAD_SIZE_BYTES by the validator. NFR #20.
            maxPayload: MAX_WS_FRAME_BYTES,
            // Only frames of 1 KB and up are compressed: the first frame of a
            // work-graph subscription is the whole activity view (52-80 KB of
            // JSON, ~10x smaller deflated); presence, chat and patches stay
            // raw. No context takeover, so no zlib window is held per socket
            // between frames (memory stays flat as connections grow).
            perMessageDeflate: {
                threshold: 1024,
                serverNoContextTakeover: true,
                clientNoContextTakeover: true,
                zlibDeflateOptions: { level: 1 },
            },
            handleProtocols: (protocols: any) => {
                const has = typeof protocols.has === 'function'
                    ? protocols.has('bearer-token-v1')
                    : protocols.includes('bearer-token-v1');
                const grant = typeof protocols.has === 'function' ? protocols.has('document-grant-v1') : protocols.includes('document-grant-v1');
                // A client offering only the resume marker (no token: SKIP_AUTH
                // dev) still needs one protocol selected or the browser fails
                // the handshake.
                const resume = typeof protocols.has === 'function' ? protocols.has(SESSION_RESUME_PROTOCOL) : protocols.includes(SESSION_RESUME_PROTOCOL);
                return grant ? 'document-grant-v1' : has ? 'bearer-token-v1' : resume ? SESSION_RESUME_PROTOCOL : false;
            },
        });

        // Server-side liveness. The client's 15s JSON ping is ECHOED here but
        // nothing ever checked that it kept arriving, and the server sent no
        // WS-protocol pings of its own — so a silently-dead socket (network
        // loss, no FIN) stayed readyState OPEN until the kernel's TCP timeout,
        // measured at ~54s. Downstream, that meant a departed peer's tile sat
        // frozen in every survivor's call grid for the same ~54s even though
        // the eviction chain fires within ~200ms of the gateway noticing.
        //
        // WS-protocol pings, deliberately NOT JSON-ping bookkeeping: browsers
        // throttle JS timers in backgrounded tabs (the 15s JSON ping can
        // stretch to minutes) but answer protocol pings from the network
        // stack unthrottled — a JSON-based sweep would false-kill every
        // backgrounded tab (see e2e backgrounded-tab.spec.ts).
        //
        // terminate() fires the socket's 'close' handler, so the entire
        // normal teardown chain runs: CallService drop → user-status: left →
        // peers evict the tile. Worst-case detection = 2× the interval.
        const livenessIntervalMs = parseInt(process.env.WS_LIVENESS_PING_INTERVAL_MS || '10000', 10);
        if (livenessIntervalMs > 0) {
            this._livenessInterval = setInterval(() => {
                this.wss.clients.forEach((client: any) => {
                    if (client.isAlive === false) {
                        this.logger.info('Liveness sweep terminating unresponsive socket', {
                            clientId: client.clientId || 'pre-session',
                        });
                        try { client.terminate(); } catch (_) { /* already gone */ }
                        return;
                    }
                    client.isAlive = false;
                    try { client.ping(); } catch (_) { /* closing */ }
                });
            }, livenessIntervalMs);
            if (typeof this._livenessInterval.unref === 'function') this._livenessInterval.unref();
        }

        this.httpServer.on('upgrade', async (request: any, socket: any, head: any) => {
            // Package 17: the proxy-reported client behind TRUSTED_PROXY_HOPS,
            // else the socket peer; and the Origin allowlist before anything else.
            const clientIp = clientIpOf(request);
            if (rejectDisallowedOriginUpgrade(request, socket, this.originPolicy, this.logger)) {
                this.metricsCollector.recordMetric('ConnectionFailures', 1);
                return;
            }

            // B3: capacity refusals respond with a complete HTTP error
            // (503/429 + Retry-After + JSON body), destroy the socket, and
            // tick wsg_connection_rejections_total{reason} — see
            // src/core/upgrade-admission.ts.
            if (this.totalConnections >= this.MAX_TOTAL_CONNECTIONS) {
                this.logger.warn('Global connection limit reached', { totalConnections: this.totalConnections, maxConnections: this.MAX_TOTAL_CONNECTIONS });
                rejectUpgrade(socket, 'total_limit', { retryAfterSeconds: this.REJECT_RETRY_AFTER_SECONDS });
                return;
            }

            const ipCount = this.connectionsByIp.get(clientIp) || 0;
            if (ipCount >= this.MAX_CONNECTIONS_PER_IP) {
                this.logger.warn('Per-IP connection limit reached', { clientIp, ipCount, maxConnectionsPerIp: this.MAX_CONNECTIONS_PER_IP });
                rejectUpgrade(socket, 'ip_limit', { retryAfterSeconds: this.REJECT_RETRY_AFTER_SECONDS });
                return;
            }

            // wave20-d2: admission gate — reject if too many concurrent auth
            // handshakes are already in flight (thundering-herd protection).
            if (!this._connectionGate.acquire()) {
                const stats = this._connectionGate.getStats();
                this.logger.warn('Connection gate saturated — rejecting upgrade', {
                    inFlight: stats.inFlight,
                    maxConcurrent: stats.maxConcurrent,
                    totalRejected: stats.totalRejected,
                });
                rejectUpgrade(socket, 'admission_gate', { retryAfterSeconds: this.REJECT_RETRY_AFTER_SECONDS });
                return;
            }

            try {
                const userContext = await this.authMiddleware.validateToken(request);
                // wave20-d2: release the handshake slot — auth completed.
                this._connectionGate.release();

                this.logger.info('Client authenticated', { userId: userContext.userId });

                this.totalConnections++;
                this.connectionsByIp.set(clientIp, ipCount + 1);

                this.wss.handleUpgrade(request, socket, head, (ws: any) => {
                    this.wss.emit('connection', ws, request, userContext);
                });
            } catch (error: any) {
                // wave20-d2: release the handshake slot on auth failure too.
                this._connectionGate.release();

                this.metricsCollector.recordMetric('ConnectionFailures', 1);
                promMetrics.recordConnectionFailure();

                // Surface the structured AuthError code (set by auth-middleware
                // to e.g. AUTH_TOKEN_EXPIRED / AUTH_TOKEN_MISSING / AUTH_FAILED)
                // both in logs and in the 401 response headers. Browsers don't
                // expose response headers to the JS WebSocket layer, but the
                // header gives reverse proxies / log aggregators something to
                // correlate on, and the body is readable when developers hit
                // the upgrade with curl during debugging.
                const errCode = typeof error?.code === 'string' ? error.code : 'AUTH_FAILED';
                const errMessage = typeof error?.message === 'string' ? error.message : 'Authentication failed';

                this.logger.error('Connection authentication failed', {
                    ip: clientIp,
                    reason: 'invalid_token',
                    code: errCode,
                    error: errMessage,
                });

                const body = JSON.stringify({ code: errCode, message: errMessage });
                const headers = [
                    'HTTP/1.1 401 Unauthorized',
                    'Content-Type: application/json',
                    `Content-Length: ${Buffer.byteLength(body)}`,
                    `X-Auth-Error-Code: ${errCode}`,
                    'Connection: close',
                    '',
                    body,
                ].join('\r\n');
                socket.write(headers);
                socket.destroy();
            }
        });

        this.wss.on('connection', async (ws: any, req: any, userContext: any) => {
            installDocumentGrantDeliveryGuard(ws, userContext ?? {});
            // Must match the key the upgrade handler counted under (package 17).
            const clientIP = clientIpOf(req);

            // EKS finding #8 — attach the message listener SYNCHRONOUSLY,
            // before the first await of session bootstrap. Frames that race
            // ahead of the {type:'session'} welcome (real-network clients,
            // raw WS consumers) are buffered (bounded) and replayed in order
            // once the session is established, instead of being dropped
            // silently because no listener existed yet. See
            // src/core/pre-session-queue.ts for the full contract.
            const preSessionFrames = new PreSessionFrameQueue({
                record: (outcome: string) => {
                    try { promMetrics.recordPreSessionFrame(outcome); } catch (_) { /* fail open */ }
                },
            });
            ws.on('message', (message: any) => preSessionFrames.offer(message));

            // Liveness sweep bookkeeping (see setupWebSocketServer). A pong
            // answers our ping; any inbound frame also proves the socket, so
            // a client mid-burst never eats a redundant terminate if one
            // pong frame is lost.
            ws.isAlive = true;
            ws.on('pong', () => { ws.isAlive = true; });
            ws.on('message', () => { ws.isAlive = true; });

            // Loop 13: the disconnect teardown below is attached only after
            // several awaits (reconnect resolve, session create, subscription
            // restore, per-service onClientConnect). A socket that closed in
            // between never ran it: the connections entry, its local
            // registry state and its Redis keys (client metadata/node/
            // channels, no TTL) leaked, and the entry counted toward the
            // saturation watermarks for good (measured: 100 probe sockets
            // opened and dropped at once -> 100 "live" connections, 0 TCP).
            // Remember an early close synchronously; the teardown runs it.
            let closedDuringSetup: { code: number; reason: any } | null = null;
            ws.once('close', (code: number, reason: any) => { closedDuringSetup = { code, reason }; });
            // `ws` emits 'error' on the socket (then closes it 1009) when a
            // frame exceeds maxPayload. Until the session's own error handler
            // is attached below, an unlistened 'error' would be an uncaught
            // exception in the process — sink it here; the close path above
            // already records the outcome.
            ws.on('error', (error: any) => {
                this.logger.warn('WebSocket error before session setup', {
                    clientIP,
                    error: error?.message,
                    code: error?.code,
                });
            });

            try {
                // One socket per clientId: a token whose clientId is still
                // held by a live local socket (a duplicated tab, a scratch
                // client reusing the browser's URL) gets a fresh clientId
                // instead of silently taking the identity over. No await
                // between this and registerLocalClient below on the restore
                // path. See refuseRestoreOverLiveSocket.
                // Package 17: a client that offers SESSION_RESUME_PROTOCOL sends
                // its resume token as the first frame instead of in the URL.
                // Anything else arriving first goes back on the queue. The
                // fresh identity binds the restore to the same subject.
                const resolveOpts: { sessionToken?: string | null; userContext: any } = { userContext: userContext ?? null };
                if (offersSessionResume(req)) {
                    const first = await preSessionFrames.takeFirstFrame(RESUME_FRAME_TIMEOUT_MS);
                    const tok = first === null ? null : parseResumeFrame(first);
                    if (first !== null && tok === null) preSessionFrames.unshift(first);
                    resolveOpts.sessionToken = tok;
                }
                const resolved = await refuseRestoreOverLiveSocket(
                    await resolveReconnection(
                        req,
                        this.sessionService,
                        this.logger,
                        this.metricsCollector,
                        resolveOpts,
                    ),
                    this.messageRouter,
                    this.logger,
                    this.metricsCollector
                );

                let clientId = resolved.clientId;
                let restored = resolved.restored;
                let sessionToken = resolved.sessionToken;
                // The FRESH authentication wins when there is one. A restored session
                // carries the context it was created with, and after a gateway restart
                // that copy left every restored client invisible to user-targeted
                // delivery: `getClientsByUserId` matched nobody and CallService planned
                // 0 invites while the callee sat connected (measured 2026-09-09 —
                // `delivered: 0, planned: 0` for a user this node had just accepted).
                // The stored context is the fallback for a reconnect that arrives with
                // a session token and no credential of its own.
                let userContextForClient = userContext || resolved.userContext;

                this.metricsCollector.recordConnection(1);
                promMetrics.recordConnection(1);

                const currentCount = this.connections.size + 1;
                if (currentCount > this._metrics.peakConnections) {
                    this._metrics.peakConnections = currentCount;
                }

                this.logger.info('Client connected', {
                    clientId,
                    ip: clientIP,
                    userId: userContext.userId,
                    restored,
                    totalConnections: this.connections.size + 1,
                });

                if (!restored) {
                    sessionToken = await this.sessionService.createSession(clientId, userContext);
                }

                const metadata: any = {
                    ip: clientIP,
                    userAgent: req.headers['user-agent'],
                    connectedAt: new Date().toISOString(),
                    userContext: userContextForClient,
                    sessionToken,
                };

                metadata.log = structuredLogger.child({
                    clientId,
                    userId: userContext && userContext.userId,
                });

                this.messageRouter.registerLocalClient(clientId, ws, metadata);
                this.connections.set(clientId, { ws, metadata });
                // Hashed group DMs this person is in, so the chat and call
                // services can admit them (background; a miss reads again).
                if (this._dmGroups && userContextForClient?.userId) {
                    void this._dmGroups.warmForUser(userContextForClient.userId);
                }

                if (restored && resolved.subscriptions.length > 0) {
                    const subsResult = await restoreSubscriptions(
                        this.messageRouter,
                        clientId,
                        resolved.subscriptions,
                        this.logger,
                        this.metricsCollector
                    );
                    if (!subsResult.ok) {
                        try { this.metricsCollector.recordReconnectionFailure('subscription_restore_failed'); } catch (e) { /* fail open */ }
                        try { promMetrics.recordReconnectionFailure(); } catch (e) { /* fail open */ }

                        this.logger.warn('Falling back to new connection after subscription restore failure', { clientId });

                        this.connections.delete(clientId);
                        try { await this.messageRouter.unregisterLocalClient(clientId); } catch (e) { /* fail open */ }

                        clientId = crypto.randomUUID();
                        restored = false;
                        sessionToken = await this.sessionService.createSession(clientId, userContext);
                        metadata.sessionToken = sessionToken;
                        metadata.userContext = userContext;
                        userContextForClient = userContext;
                        this.messageRouter.registerLocalClient(clientId, ws, metadata);
                        this.connections.set(clientId, { ws, metadata });
                    } else {
                        try { this.metricsCollector.recordReconnectionSuccess(resolved.sessionAgeMs || 0); } catch (e) { /* fail open */ }
                        try { promMetrics.recordReconnectionSuccess(); } catch (e) { /* fail open */ }
                    }
                } else if (restored) {
                    try { this.metricsCollector.recordReconnectionSuccess(resolved.sessionAgeMs || 0); } catch (e) { /* fail open */ }
                    try { promMetrics.recordReconnectionSuccess(); } catch (e) { /* fail open */ }
                }

                for (const [serviceName, service] of this.services) {
                    if (typeof service.onClientConnect === 'function') {
                        try {
                            await service.onClientConnect(clientId);
                        } catch (error: any) {
                            this.logger.error('Error in service onClientConnect handler', { serviceName, errorMessage: error && error.message });
                        }
                    }
                }

                const cleanupHeartbeatOnly = attachWsHeartbeat(ws, KEEPALIVE_INTERVAL_MS);
                // The socket lives no longer than its token: closed with 4001
                // (after an AUTH_TOKEN_EXPIRED frame) at exp + grace.
                const cancelTokenExpiry = scheduleTokenExpiryClose(ws, userContextForClient, {
                    graceMs: tokenExpiryGraceMs(process.env),
                    onExpire: ({ expiresAt }) => metadata.log.info(
                        { expiresAt: new Date(expiresAt).toISOString() },
                        'Token expired; closing the socket (4001)',
                    ),
                });
                const cleanupHeartbeat = () => { cleanupHeartbeatOnly(); cancelTokenExpiry(); };

                // EKS finding #8 — inbound frames now flow through the
                // pre-session queue's listener (attached synchronously at
                // connection time, above). This is the dispatch target the
                // queue replays into once the session frame has been sent.
                const dispatchInboundFrame = async (message: any) => {
                    try {
                        const rawMessage = Buffer.isBuffer(message) ? message.toString('utf8') : message;
                        await this.handleMessage(clientId, rawMessage);
                    } catch (error: any) {
                        this.logger.error('Unhandled error in message handler', {
                            clientId,
                            error: error.message,
                            stack: error.stack,
                        });
                        this.sendToClient(clientId, {
                            type: 'error',
                            code: 'INTERNAL_ERROR',
                            message: 'Internal server error',
                            timestamp: new Date().toISOString(),
                        });
                    }
                };

                // Session-restore takeover guard (2026-08-21): a reconnect
                // with the same sessionToken RESTORES the same clientId, and
                // registerLocalClient/connections.set overwrite the entry to
                // point at the NEW socket. When the OLD socket's close event
                // then fires (React StrictMode double-connect in dev; slow
                // TCP teardown on refresh in prod), running the full
                // handleClientDisconnect would tear down the new
                // connection's registration: user→client mapping dropped
                // (targeted invites stop reaching the user), subscriptions
                // cleared, and CallService.handleDisconnect fired mid-call.
                // Only the socket that CURRENTLY owns the clientId may run
                // disconnect teardown.
                const ownsRegistration = () => {
                    const conn = this.connections.get(clientId);
                    return !conn || conn.ws === ws;
                };

                const onClose = (code: number, reason: any) => {
                    cleanupHeartbeat();
                    this.metricsCollector.recordConnection(-1);
                    promMetrics.recordConnection(-1);
                    promMetrics.recordDisconnect(code);
                    const reasonText = reason && reason.toString
                        ? reason.toString('utf8').slice(0, 120)
                        : '';
                    if (!ownsRegistration()) {
                        metadata.log.info(
                            { code, reason: reasonText || undefined },
                            'Stale socket closed — clientId taken over by a newer connection; skipping disconnect teardown',
                        );
                        this.releaseConnectionSlot(clientIP);
                        return;
                    }
                    metadata.log.info(
                        {
                            code,
                            codeClass: promMetrics.classifyCloseCode(code),
                            reason: reasonText || undefined,
                            totalConnections: this.connections.size - 1,
                        },
                        'Client disconnected',
                    );
                    this.handleClientDisconnect(clientId, clientIP, ws);
                };
                ws.on('close', onClose);
                if (closedDuringSetup) {
                    const early = closedDuringSetup as { code: number; reason: any };
                    onClose(early.code, early.reason);
                }

                ws.on('error', (error: any) => {
                    cleanupHeartbeat();
                    this.metricsCollector.recordConnection(-1);
                    promMetrics.recordConnection(-1);
                    metadata.log.error({ error: error.message }, 'WebSocket error');
                    if (!ownsRegistration()) {
                        this.releaseConnectionSlot(clientIP);
                        return;
                    }
                    this.handleClientDisconnect(clientId, clientIP, ws);
                });

                this.sendToClient(clientId, {
                    type: 'session',
                    status: 'connected',
                    clientId,
                    sessionToken,
                    restored,
                    nodeId: this.nodeManager.nodeId,
                    enabledServices: config.server.enabledServices,
                    timestamp: new Date().toISOString(),
                });

                metadata.log.info({ restored }, 'Session welcome dispatched');

                // EKS finding #8 — session established: replay any frames
                // that arrived during bootstrap in order, then flip the
                // queue to direct dispatch.
                if (preSessionFrames.queuedCount > 0) {
                    metadata.log.info(
                        { queuedFrames: preSessionFrames.queuedCount },
                        'Replaying pre-session frames',
                    );
                }
                await preSessionFrames.establish(dispatchInboundFrame);
                if (preSessionFrames.droppedCount > 0) {
                    metadata.log.warn(
                        { dropped: preSessionFrames.droppedCount, bound: PRE_SESSION_QUEUE_MAX },
                        'Pre-session frame queue overflowed; frames beyond the bound were dropped',
                    );
                }

                try {
                    const callService = this.services.get('call');
                    const replayUserId = userContextForClient?.userId;
                    if (
                        callService &&
                        typeof (callService as any).replayActiveInvitesForUser === 'function' &&
                        replayUserId
                    ) {
                        await (callService as any).replayActiveInvitesForUser(clientId, replayUserId);
                    }
                } catch (error: any) {
                    metadata.log.warn({ err: error?.message ?? error }, 'replayActiveInvitesForUser failed');
                }

                // Notification replay-on-connect — hand the freshly-connected
                // tab its UNREAD notification set as a single bulk-update so
                // the inbox is populated without a round-trip (the hook
                // expects this). Scoped to THIS clientId, not fanned out.
                try {
                    const notificationService = this.services.get('notification');
                    const notifUserId = userContextForClient?.userId;
                    if (
                        notificationService &&
                        typeof (notificationService as any).replayUnreadForUser === 'function' &&
                        notifUserId
                    ) {
                        await (notificationService as any).replayUnreadForUser(clientId, notifUserId);
                    }
                } catch (error: any) {
                    metadata.log.warn({ err: error?.message ?? error }, 'notification replayUnreadForUser failed');
                }
            } catch (error: any) {
                // EKS finding #8 — the session never got established; count
                // any buffered frames as dropped (they die with the socket).
                preSessionFrames.abandon();
                this.logger.error('Unhandled error in connection handler', {
                    ip: clientIP,
                    error: error.message,
                    stack: error.stack,
                });
                if (ws.readyState === (WebSocket as any).OPEN || ws.readyState === (WebSocket as any).CONNECTING) {
                    ws.close(1011, 'Unexpected server error');
                }
            }
        });
    }

    async handleMessage(clientId: string, rawMessage: any): Promise<void> {
        const correlationId = crypto.randomUUID();
        const correlatedLogger = this.logger.withCorrelation(correlationId);

        try {
            const startTime = Date.now();
            this._metrics.messagesReceived++;

            // ---- Heartbeat frame fast-path ---------------------------------
            // The client sends `{ type: 'ping', ts: <number> }` every 15s as
            // a JSON-level heartbeat (distinct from the WS-level ping/pong
            // the lib already speaks). Echo with `{ type: 'pong', ts }` so
            // the client can detect silent half-open sockets. Handled here,
            // BEFORE validateAndRateLimit, because the validator requires
            // a `service` + `action` shape that pings don't carry.
            //
            // Package 17: the frame's size and rate budget are checked FIRST,
            // before anything parses it — pings and refused frames count too.
            if (!(await this.messageRouter.admitRawFrame(clientId, rawMessage))) {
                return;
            }
            try {
                // A ping is a few dozen bytes; never parse a big frame here.
                const parsed = typeof rawMessage === 'string' && rawMessage.length <= 256
                    ? JSON.parse(rawMessage)
                    : null;
                if (parsed && typeof parsed === 'object' && parsed.type === 'ping') {
                    this.sendToClient(clientId, {
                        type: 'pong',
                        ts: typeof parsed.ts === 'number' ? parsed.ts : Date.now(),
                    });
                    return;
                }
            } catch {
                // Not JSON / not our shape — fall through to normal validator.
            }

            const message = await this.messageRouter.validateAndRateLimit(clientId, rawMessage, { rawAdmitted: true });

            if (!message) {
                return;
            }

            correlatedLogger.debug('Message received', { clientId, service: message.service, action: message.action });

            const { service, action, ...data } = message;
            const documentContext = this.messageRouter.getClientData(clientId)?.userContext;
            if (documentContext?.documentGrantToken && service !== 'crdt' && service !== 'fileupload') {
                this.sendToClient(clientId, { type: 'error', code: 'DOCUMENT_SCOPE_REQUIRED', message: 'Document grants only authorize the document transport' });
                return;
            }

            const serviceInstance = this.services.get(service);
            if (!serviceInstance) {
                this.sendToClient(clientId, {
                    type: 'error',
                    code: 'SERVICE_NOT_AVAILABLE',
                    message: `Service '${service}' not available`,
                    availableServices: Array.from(this.services.keys()),
                    timestamp: new Date().toISOString(),
                });
                return;
            }

            try {
                if (!data.correlationId) {
                    data.correlationId = correlationId;
                }

                // Establish AsyncLocalStorage request context so any
                // logger.* call inside the downstream service tree (CallService,
                // PresenceService, ChatService …) auto-enriches with this
                // WS frame's correlationId. The logger reads getCorrelationId()
                // from service-runtime — without runWithRequestContext here,
                // correlation IDs only show up on the top-level handleMessage
                // log line, not on the inner Redis / peer / handler logs.
                // Span name embeds service.action so per-verb traces (call.invite,
                // chat.send …) are distinguishable in the trace UI.
                // The channel gate is synchronous; look the tenant of a room
                // or DM up in the shared store before anything asks it.
                const tenantChannels = tenantChannelsOf(service, data);
                if (tenantChannels.length > 0) await preauthorizeTenantChannels(documentContext, tenantChannels);
                await runWithRequestContext(
                    { correlationId, startedAt: Date.now(), metadata: new Map() },
                    () => withSpan(
                        `ws.${service}.${action}`,
                        {
                            'ws.service': service,
                            'ws.action': action,
                            'ws.client_id': clientId,
                        },
                        async () => serviceInstance.handleAction(clientId, action, data),
                    ),
                );

                const latency = Date.now() - startTime;
                this.metricsCollector.recordMessage(latency);
                promMetrics.recordMessage();
            } catch (error: any) {
                this._metrics.messageErrors++;
                correlatedLogger.error('Message routing failed', {
                    error: error.message,
                    clientId,
                    service,
                    action,
                });
                this.sendToClient(clientId, {
                    type: 'error',
                    code: 'SERVICE_ERROR',
                    message: 'Failed to process message',
                    timestamp: new Date().toISOString(),
                });

                const latency = Date.now() - startTime;
                this.metricsCollector.recordMessage(latency);
            }
        } catch (error: any) {
            correlatedLogger.error('Unhandled error in message handler', {
                clientId,
                error: error.message,
                stack: error.stack,
            });
            this.sendToClient(clientId, {
                type: 'error',
                code: 'INTERNAL_ERROR',
                message: 'Internal server error',
                timestamp: new Date().toISOString(),
            });
        }
    }

    /** Per-SOCKET accounting: every accepted upgrade incremented these,
     *  so every socket close must decrement them EXACTLY once — even
     *  when the close skips client-registration teardown because a
     *  newer connection took over the clientId (session restore). The
     *  takeover-skip previously leaked connectionsByIp until the per-IP
     *  cap tripped and the gateway 429'd every new WS from that IP. */
    releaseConnectionSlot(clientIP: string): void {
        this.totalConnections--;

        const ipCount = this.connectionsByIp.get(clientIP);
        if (ipCount !== undefined) {
            if (ipCount <= 1) {
                this.connectionsByIp.delete(clientIP);
            } else {
                this.connectionsByIp.set(clientIP, ipCount - 1);
            }
        }
    }

    /**
     * @param ws  The socket that closed. Threaded through so the teardown can
     *   re-check ownership at the moment it destroys something: the
     *   `ownsRegistration()` guard at the close site is evaluated once,
     *   synchronously, but everything below awaits — and a session-restore
     *   reconnect lands inside that window, after which this clientId belongs
     *   to a live socket that must not be torn down.
     */
    async handleClientDisconnect(clientId: string, clientIP: string, ws?: any): Promise<void> {
        this.releaseConnectionSlot(clientIP);

        await withSpan(
            'ws.client.disconnect',
            { 'ws.client_id': clientId },
            async () => {
                // Resumed on another node while this one still held the old
                // socket: the person has not left, so nothing shared may end.
                const movedAway = await this.messageRouter.isClientHeldElsewhere(clientId);
                if (movedAway) {
                    this.messageRouter.markClientMovedAway(clientId);
                    this.logger.info('Client resumed on another node; dropping local state only', { clientId });
                }
                for (const [serviceName, service] of this.services) {
                    const handler = movedAway
                        ? movedAwayHandler(serviceName, service)
                        : service.handleDisconnect || service.onClientDisconnect;
                    if (handler) {
                        try {
                            await handler.call(service, clientId);
                        } catch (error: any) {
                            this.logger.error('Error in service disconnect handler', { serviceName, errorMessage: error && error.message });
                        }
                    }
                }

                await this.messageRouter.unregisterLocalClient(clientId, ws);
                // Same reason: only drop the connection entry if it is still
                // the socket that closed. Deleting a newer socket's entry here
                // is what left `sendToClient` unable to find a live client.
                const conn = this.connections.get(clientId);
                if (!ws || !conn || conn.ws === ws) this.connections.delete(clientId);
            },
        );
    }

    sendToClient(clientId: string, message: any): any {
        this._metrics.messagesSent++;
        return this.messageRouter.sendToClient(clientId, message);
    }

    generateClientId(): string {
        return `client_${Date.now()}_${crypto.randomBytes(8).toString('hex')}`;
    }

    /**
     * Kubernetes-style readiness probe (PR-W1.5 follow-up).
     *
     * Synchronous, O(1) memory lookup — does NOT issue Redis/DDB/peer
     * RPCs. The ALB target group consumes this to decide when the pod
     * can accept WS upgrades. Returns:
     *   200 + {"ready":true,...}   when the readiness gate is open
     *   503 + {"ready":false,...}  otherwise (boot, cluster joining,
     *                              no peers visible at N>1)
     *
     * Distinct from /health, which runs deep checks (Redis ping, DDB
     * DescribeTable, cluster membership snapshot) and serves the
     * liveness role. /health is allowed to do I/O; /ready must not.
     *
     * State machine the gate encodes:
     *   idle      — nodeManager not yet constructed
     *               (httpServer is up before initialize() finishes)
     *   connecting — clusterManager attached, state ∈ {joining}
     *   joined    — clusterManager.state === 'joined' but at N>1 no
     *               other peers visible yet
     *   ready     — joined AND (N===1 OR ≥1 other peer visible)
     */
    handleReadinessProbe(_req: any, res: any): void {
        const nm = this.nodeManager;
        // Probe is conservative: pre-NodeManager construction (very early
        // boot) we report not-ready so the LB keeps the pod out of
        // rotation until the gate is actually wired.
        const ready = nm && typeof nm.readinessProbeReady === 'function'
            ? Boolean(nm.readinessProbeReady())
            : false;
        const body: Record<string, any> = {
            ready,
            nodeId: nm && nm.nodeId ? nm.nodeId : null,
            httpReady: nm ? Boolean(nm._httpReady) : false,
            clusterManagerWired: nm ? nm._clusterManager !== null : false,
            expectedClusterSize: nm ? nm._expectedClusterSize : null,
        };
        // Include the cluster state when available — useful when /ready is
        // 503 and an operator wants to know *why* without grepping logs.
        if (nm && nm._clusterManager) {
            try {
                const s = typeof nm._clusterManager.state === 'function'
                    ? nm._clusterManager.state()
                    : nm._clusterManager.state;
                body.clusterState = s || null;
            } catch (err: any) {
                body.clusterState = 'error';
                body.clusterStateError = err && err.message;
            }
        }
        // PR-W3.4 — surface the combined cluster-health snapshot so
        // operators can distinguish 'partitioned' (split-brain → 503)
        // from 'degraded' (Redis blip → still 200) from 'healthy'.
        if (nm && typeof nm.getClusterHealth === 'function') {
            const snap = nm.getClusterHealth();
            body.clusterHealth = {
                status: snap.status,
                gossipPeers: snap.gossipPeers,
                redisPeers: snap.redisPeers,
                redisReachable: snap.redisReachable,
            };
            if (snap.from) body.clusterHealth.from = snap.from;
        }
        const code = ready ? 200 : 503;
        res.writeHead(code, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(body));
    }

    async handleHealthCheck(req: any, res: any): Promise<void> {
        if (!this._healthHandler) {
            const HEARTBEAT_STALE_MS = 30_000;
            this._healthHandler = makeHealthHandler({
                service: 'gateway',
                version: process.env.SERVICE_VERSION || '0.1.0',
                checks: [
                    {
                        // EKS findings #13 + #14 — TIERED readiness.
                        //
                        // Traffic-serving readiness = HTTP up AND (Redis
                        // reachable when Redis is required). Cluster gossip
                        // state is INFORMATIONAL: a `partitioned` status (a
                        // gossip-layer problem) no longer zeroes out Service
                        // endpoints, because split-brained pods serve fine via
                        // Redis coordination (#14), and a fresh pod still
                        // forming the mesh must not deadlock the rollout (#13).
                        //
                        // Strict mode (WSG_READINESS_REQUIRE_CLUSTER=true)
                        // restores the pre-fix behavior — `partitioned` flips
                        // ok:false — EXCEPT during the formation grace window,
                        // where partitioned is expected.
                        //
                        // Deliberately does NOT call the partition-gating
                        // readiness predicate on the node manager: that
                        // predicate hard-503s on `partitioned` and on a
                        // fresh N>1 pod with no peers yet, which is exactly the
                        // outage/deadlock these findings fix. The cluster-join
                        // signal stays observable in details.clusterHealth.
                        name: 'readiness-probe',
                        check: async () => {
                            const nm = this.nodeManager;
                            const httpReady = nm ? Boolean(nm._httpReady) : false;
                            const redisRequired = !insecureDevMode()
                                || String(process.env.REDIS_REQUIRED || '').toLowerCase() === 'true';
                            const details: Record<string, any> = {
                                httpReady,
                                clusterManagerWired: nm ? nm._clusterManager !== null : false,
                                expectedClusterSize: nm ? nm._expectedClusterSize : null,
                                redisRequired,
                                insecureDevMode: insecureDevMode(),
                                redisConnected: this.redisConnected === true,
                            };

                            // Cluster gossip status — informational, surfaced
                            // so an operator inspecting a degraded/partitioned
                            // cluster sees which substrate is missing without
                            // grepping logs.
                            let clusterStatus: 'healthy' | 'degraded' | 'partitioned' = 'healthy';
                            if (nm && typeof nm.getClusterHealth === 'function') {
                                const snap = nm.getClusterHealth();
                                clusterStatus = snap.status;
                                details.clusterHealth = {
                                    status: snap.status,
                                    gossipPeers: snap.gossipPeers,
                                    redisPeers: snap.redisPeers,
                                    redisReachable: snap.redisReachable,
                                };
                                if (snap.from) details.clusterHealth.from = snap.from;
                            }

                            const strictCluster = readinessRequiresCluster();
                            const graceMs = formationGraceMs();
                            const inGrace = inFormationGrace(process.uptime() * 1000, graceMs);
                            details.readinessMode = strictCluster ? 'strict-cluster' : 'serve-traffic';
                            if (inGrace) details.formationGrace = true;

                            // EKS finding #18 — connection-saturation shed tier.
                            // Feed the live connection count + the hard cap into
                            // the stateful hysteresis machine; a shedding pod
                            // marks itself NotReady (sheds NEW conns) while still
                            // serving its established sockets. Source-of-truth for
                            // the live count is the same `totalConnections` the
                            // hard-cap check at the upgrade path uses (~line 1773).
                            const liveConnections = this.totalConnections;
                            // EKS finding #18 (cross-ref #12/#16) — read the p99
                            // event-loop lag (PRIMARY saturation signal). null when
                            // the perf_hooks monitor is unavailable → lag arm fails
                            // open and only the conn-count backstop applies.
                            const lagMs = readEventLoopLagMs('p99');
                            const sat = this._connSaturationTracker.evaluate(
                                liveConnections,
                                this.MAX_TOTAL_CONNECTIONS,
                                lagMs,
                            );
                            details.connectionSaturation = {
                                live: liveConnections,
                                max: this.MAX_TOTAL_CONNECTIONS,
                                highWatermark: sat.highWatermark,
                                lowWatermark: sat.lowWatermark,
                                shedding: sat.shedding,
                                lagShedding: sat.lagShedding,
                                eventLoopLagMs: lagMs,
                            };
                            try {
                                promMetrics.setLiveConnections(liveConnections);
                                promMetrics.setConnectionCapacity(this.MAX_TOTAL_CONNECTIONS);
                                const lagSec = readEventLoopLagSeconds('p99');
                                if (lagSec !== null) promMetrics.setEventLoopLagSeconds(lagSec);
                                if (sat.enteredShedding) {
                                    promMetrics.recordReadinessSheddingEntered();
                                    this.logger.warn(
                                        'Saturation readiness shed engaged — marking NotReady to shed NEW connections (EKS #18)',
                                        {
                                            live: liveConnections,
                                            highWatermark: sat.highWatermark,
                                            max: this.MAX_TOTAL_CONNECTIONS,
                                            eventLoopLagMs: lagMs,
                                            lagShedding: sat.lagShedding,
                                            connShedding: sat.shedding,
                                        },
                                    );
                                }
                            } catch (_e) { /* metrics best-effort */ }

                            const verdict = readinessVerdict({
                                httpReady,
                                redisRequired,
                                redisConnected: this.redisConnected === true,
                                clusterStatus,
                                strictCluster,
                                inGrace,
                                eventLoopShedding: sat.lagShedding,
                                connectionShedding: sat.shedding,
                            });
                            details.readinessReason = verdict.reason;

                            return {
                                ok: verdict.ok,
                                details,
                            };
                        },
                    },
                    {
                        name: 'redis',
                        check: async () => {
                            const ok = this.redisConnected === true;
                            return {
                                ok,
                                details: {
                                    redis: ok ? 'connected' : 'disconnected',
                                    nodeId: this.nodeManager?.nodeId,
                                    websocket: 'running',
                                    uptime: process.uptime(),
                                    connections: this.connections.size,
                                    enabledServices: config.server.enabledServices,
                                    memoryUsage: process.memoryUsage(),
                                },
                            };
                        },
                    },
                    {
                        name: 'cluster-membership',
                        check: async () => {
                            let cluster: any = null;
                            try {
                                cluster = await postmortemInternal.resolveCluster({ logger: this.logger });
                            } catch (_) { cluster = null; }
                            if (!cluster) {
                                return { ok: true, details: { wired: false } };
                            }
                            try {
                                const snap = cluster.snapshot();
                                const selfId = snap.nodeId;
                                const self = (snap.membership || []).find((m: any) => m.id === selfId);
                                if (!self) {
                                    return { ok: false, details: { wired: true, reason: 'self-missing-from-membership', nodeId: selfId } };
                                }
                                const ageMs = Date.now() - (self.lastSeen || 0);
                                const ok = self.status === 'ALIVE' && ageMs < HEARTBEAT_STALE_MS;
                                return {
                                    ok,
                                    details: {
                                        wired: true,
                                        nodeId: selfId,
                                        status: self.status,
                                        lastSeenAgeMs: ageMs,
                                        membershipSize: (snap.membership || []).length,
                                    },
                                };
                            } catch (err: any) {
                                return { ok: false, details: { wired: true, error: err && err.message } };
                            }
                        },
                    },
                    {
                        // Phase 50 — pipeline probe. Returns probeStatus = ok / degraded / broken
                        // so operators can distinguish "no pipeline traffic yet" (ok), "bridge wired
                        // but stale" (degraded), and "bridge not wired at all" (broken). Always
                        // returns ok at the check-level so a stale pipeline doesn't trip the gateway
                        // overall health — the signal is in `details.probeStatus`.
                        name: 'pipeline',
                        check: async () => {
                            const bridge = this.pipelineBridge;
                            if (!bridge) {
                                return {
                                    ok: true,
                                    details: { probeStatus: 'broken', reason: 'bridge-not-wired' },
                                };
                            }
                            const lastEventAt = typeof bridge.getLastEventAt === 'function'
                                ? bridge.getLastEventAt()
                                : null;
                            const started = bridge._started === true;
                            if (!started) {
                                return {
                                    ok: true,
                                    details: { probeStatus: 'broken', reason: 'bridge-not-started' },
                                };
                            }
                            // No traffic ever observed → ok (cold start is not degraded).
                            // After first event, if >5 minutes stale → degraded.
                            const PIPELINE_STALE_MS = Number(process.env.PIPELINE_STALE_MS) || 5 * 60 * 1000;
                            let probeStatus: 'ok' | 'degraded' = 'ok';
                            if (lastEventAt != null) {
                                const ageMs = Date.now() - lastEventAt;
                                if (ageMs > PIPELINE_STALE_MS) probeStatus = 'degraded';
                            }
                            const bp = typeof bridge.getBackpressureStats === 'function'
                                ? bridge.getBackpressureStats()
                                : null;
                            return {
                                ok: true,
                                details: {
                                    probeStatus,
                                    started,
                                    lastEventAt,
                                    lastEventAgeMs: lastEventAt != null ? Date.now() - lastEventAt : null,
                                    ...(bp ? { backpressureDropped: bp.totalDropped } : {}),
                                },
                            };
                        },
                    },
                    {
                        name: 'dynamodb',
                        check: async () => {
                            if (!this.dynamoClient) {
                                return { ok: true, details: { wired: false } };
                            }
                            const tables = [
                                tableName(process.env.DYNAMODB_CRDT_TABLE || 'crdt-snapshots'),
                                tableName(process.env.DYNAMODB_DOCUMENTS_TABLE || 'crdt-documents'),
                            ];
                            const results: Record<string, string> = {};
                            let allOk = true;
                            for (const t of tables) {
                                try {
                                    await this.dynamoClient.send(new DescribeTableCommand({ TableName: t }));
                                    results[t] = 'ok';
                                } catch (err: any) {
                                    allOk = false;
                                    results[t] = (err && err.name) || 'error';
                                }
                            }
                            return { ok: allOk, details: { tables: results } };
                        },
                    },
                ],
            });
        }

        // Cell-architecture Phase 1 — surface which cell served this request so
        // an operator (or the cell router) can confirm cell placement straight
        // off /health. CELL_ID is set by the helm chart only when cell.cellId is
        // configured; null in single-cell deploys. Additive field — the
        // makeHealthHandler body shape is otherwise unchanged.
        const cellId = (process.env.CELL_ID || '').trim() || null;
        const adapter: any = {
            status(code: number) {
                this._code = code;
                return this;
            },
            json(body: any) {
                const bodyWithCell = (body && typeof body === 'object')
                    ? { ...body, cellId }
                    : body;
                res.writeHead(this._code || 200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify(bodyWithCell, null, 2));
                return this;
            },
        };
        await this._healthHandler(req, adapter);
    }

    async handleClusterInfo(req: any, res: any): Promise<void> {
        const clusterInfo = await this.nodeManager?.getClusterInfo() || {
            nodes: [],
            totalNodes: 1,
            totalConnections: this.connections.size,
        };

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(clusterInfo, null, 2));
    }

    async handleStats(req: any, res: any): Promise<void> {
        const stats: any = {
            node: this.messageRouter?.getStats() || {},
            services: {},
        };

        for (const [serviceName, service] of this.services) {
            if (service.getStats) {
                stats.services[serviceName] = service.getStats();
            }
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(stats, null, 2));
    }

    async handleMetrics(req: any, res: any): Promise<void> {
        const crdtService = this.services.get('crdt');
        const crdtStats = crdtService ? crdtService.getStats() : {};
        let totalYDocMemoryMB = 0;
        if (crdtService && crdtService.channelStates) {
            const Y = require('yjs');
            for (const state of crdtService.channelStates.values()) {
                if (state.ydoc) {
                    try {
                        const encoded = Y.encodeStateAsUpdate(state.ydoc);
                        totalYDocMemoryMB += encoded.byteLength;
                    } catch (_) { /* ignore encoding errors */ }
                }
            }
            totalYDocMemoryMB = Math.round((totalYDocMemoryMB / (1024 * 1024)) * 100) / 100;
        }

        const metrics = {
            connections: {
                current: this.connections.size,
                peak: this._metrics.peakConnections,
            },
            messages: {
                received: this._metrics.messagesReceived,
                sent: this._metrics.messagesSent,
                errors: this._metrics.messageErrors,
            },
            crdt: {
                activeDocuments: crdtStats.activeChannels || 0,
                totalYDocMemoryMB,
            },
            redis: {
                status: this.redisConnected ? 'connected' : 'disconnected',
            },
            uptime: Math.round((Date.now() - this._metrics.startTime) / 1000),
        };

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(metrics, null, 2));
    }

    /**
     * POST /hooks/pipeline/:path — external webhook endpoint.
     *
     * Phase 48: this used to "validate sig + log + 202" without actually
     * triggering anything — external systems thought they were starting
     * pipelines while nothing ran. Now:
     *   1. (Optional) HMAC-SHA256 verify against PIPELINE_WEBHOOK_SECRET
     *      via the `x-webhook-signature` header (sha256=<hex>) over the raw
     *      request body. When the env var is unset, signature is treated as
     *      "skipped" (dev mode) and an info log records that.
     *   2. Forward the parsed body to PipelineService.triggerFromWebhook —
     *      same trigger path as a WS-initiated run, so it routes through
     *      PipelineModule.trigger when one is registered.
     *   3. Emit the existing `pipeline.webhook.triggered` event onto the
     *      pipeline event source for observability (preserves prior contract).
     *   4. Audit-log every hit (signed/verified, downstream runId, at).
     *   5. Map outcomes:
     *        success                           → 202 { accepted, path, runId }
     *        PipelineModule trigger throws     → 502 { error, code }
     *        signature header present but bad  → 401 { error, code }
     */
    async handlePipelineWebhook(req: any, res: any, urlPathOnly: string): Promise<void> {
        const PREFIX = '/hooks/pipeline/';
        let webhookPath = urlPathOnly.slice(PREFIX.length);
        webhookPath = webhookPath.replace(/\/+$/, '');

        if (!webhookPath) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'webhook path is required' }));
            return;
        }

        const MAX_BODY_BYTES = 1024 * 1024; // 1 MiB

        const chunks: Buffer[] = [];
        let received = 0;
        let tooLarge = false;

        req.on('data', (chunk: Buffer) => {
            if (tooLarge) return;
            received += chunk.length;
            if (received > MAX_BODY_BYTES) {
                tooLarge = true;
                return;
            }
            chunks.push(chunk);
        });

        req.on('end', async () => {
            if (tooLarge) {
                res.writeHead(413, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: 'payload too large' }));
                return;
            }

            const rawBuffer = Buffer.concat(chunks);
            const raw = rawBuffer.toString('utf8');

            // ─── Signature verification (via distributed-core verifySignature) ──
            const secret = process.env.PIPELINE_WEBHOOK_SECRET;
            // NFR #176: no secret used to mean "accept unsigned" — anyone could
            // start a pipeline with the gateway's service credentials. Now it
            // fails closed unless the process is explicitly dev-open
            // (SERVICE_AUTH_DEV_OPEN=true, the internal routes' flag, or
            // SKIP_AUTH=true, the LVS webhook's dev rule).
            if (webhookSecretMode(process.env) === 'refuse') {
                this.logger.warn('[pipeline-webhook] refused: PIPELINE_WEBHOOK_SECRET is not set', { webhookPath });
                res.writeHead(503, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({
                    error: { code: 'WEBHOOK_SECRET_UNSET', message: 'pipeline webhooks are disabled until PIPELINE_WEBHOOK_SECRET is set' },
                }));
                return;
            }
            const sigHeader = (req.headers['x-webhook-signature'] || '') as string;
            let signatureVerified = false;
            if (secret && secret.length > 0) {
                if (!sigHeader) {
                    this.logger.warn('[pipeline-webhook] missing signature', { webhookPath });
                    res.writeHead(401, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({
                        error: { code: 'AUTH_TOKEN_MISSING', message: 'x-webhook-signature header required' },
                    }));
                    return;
                }
                const ok = dcVerifySignature(secret, rawBuffer, sigHeader);
                if (!ok) {
                    this.logger.warn('[pipeline-webhook] signature mismatch', { webhookPath });
                    res.writeHead(401, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({
                        error: { code: 'AUTH_TOKEN_INVALID', message: 'invalid webhook signature' },
                    }));
                    return;
                }
                signatureVerified = true;
            }
            // ────────────────────────────────────────────────────────────────

            const contentType = (req.headers['content-type'] || '').toLowerCase();
            let body: any;
            if (raw.length === 0) {
                body = null;
            } else if (contentType.includes('application/json')) {
                try {
                    body = JSON.parse(raw);
                } catch (err: any) {
                    res.writeHead(400, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ error: 'invalid JSON body' }));
                    return;
                }
            } else {
                body = raw;
            }

            const safeHeaders: Record<string, string> = {};
            for (const [name, value] of Object.entries(req.headers)) {
                const lower = name.toLowerCase();
                if (lower === 'authorization' || lower === 'cookie' || lower === 'proxy-authorization') {
                    continue;
                }
                safeHeaders[lower] = Array.isArray(value) ? value.join(', ') : (value as string);
            }

            const at = new Date().toISOString();

            // ─── Forward to PipelineService.triggerFromWebhook ──────────────
            // The webhookPath maps 1:1 to pipelineId. The PipelineModule is
            // responsible for resolving the pipelineId to a definition.
            const pipelineService = this.services && this.services.get
                ? this.services.get('pipeline')
                : null;

            let runId: string | undefined;
            if (pipelineService && typeof pipelineService.triggerFromWebhook === 'function') {
                try {
                    const result = await pipelineService.triggerFromWebhook(
                        webhookPath,
                        body,
                        { userId: 'webhook', triggerType: 'webhook', webhookPath },
                    );
                    runId = result && result.runId;
                } catch (err: any) {
                    // Audit-log the failure before responding.
                    this.logger.error('[pipeline-webhook] trigger failed', {
                        webhookPath,
                        pipelineId: webhookPath,
                        signatureVerified,
                        error: err && err.message ? err.message : String(err),
                        at,
                        source: 'webhook',
                    });
                    res.writeHead(502, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({
                        error: {
                            code: 'SERVICE_UNAVAILABLE',
                            message: `pipeline trigger failed: ${err && err.message ? err.message : String(err)}`,
                            pipelineId: webhookPath,
                        },
                    }));
                    return;
                }
            } else {
                this.logger.warn('[pipeline-webhook] pipelineService.triggerFromWebhook unavailable', {
                    webhookPath,
                });
            }
            // ────────────────────────────────────────────────────────────────

            // Audit log: every webhook hit, signed/verified state, runId.
            this.logger.info('[pipeline-webhook] audit', {
                timestamp: at,
                pipelineId: webhookPath,
                signatureVerified,
                runId,
                source: 'webhook',
            });

            // Preserve existing event-source emit contract for observers.
            const payload = {
                webhookPath,
                body,
                headers: safeHeaders,
                runId,
                signatureVerified,
                at,
            };

            if (this.pipelineEventSource && typeof this.pipelineEventSource.emit === 'function') {
                try {
                    this.pipelineEventSource.emit('event', {
                        eventType: 'pipeline.webhook.triggered',
                        payload,
                    });
                } catch (err: any) {
                    this.logger.error('[pipeline-webhook] emit failed', err?.message || err);
                }
            } else {
                this.logger.warn('[pipeline-webhook] pipelineEventSource not available');
            }

            res.writeHead(202, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ accepted: true, path: webhookPath, runId }));
        });

        req.on('error', (err: any) => {
            this.logger.warn('[pipeline-webhook] request error', err?.message || err);
            try {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: 'request aborted' }));
            } catch (_) { /* connection already closed */ }
        });
    }

    /**
     * GET /api/presence/channel/:channel
     *
     * Browser-facing presence snapshot. Mounted ahead of the dispatcher's
     * HMAC-gated /api/presence/:channel route so the path prefix doesn't
     * collide. Returns the same registry+in-memory union the WS
     * `presence:subscribed` reply ships, letting the client reuse one
     * merge code path regardless of which reply lands first.
     *
     * Auth: Cognito ID token via `Authorization: Bearer <token>`. We mint
     * a fake WS-upgrade-style request whose `sec-websocket-protocol`
     * carries the bearer, then delegate to the existing AuthMiddleware so
     * the JWT verify path (and dev SKIP_AUTH bypass) stays in one place.
     */
    async handlePresenceChannelSnapshot(req: any, res: any, urlPathOnly: string): Promise<void> {
        // CORS — the frontend dev server (default :15174) hits this from a
        // different origin than the gateway HTTP (:8080). The WS upgrade
        // bypasses CORS but a plain fetch doesn't. Echo the request origin
        // (or '*' as fallback) so the browser accepts the response, and
        // short-circuit OPTIONS preflight with the same headers.
        // Package 17: allowlisted origins only (edge-policy.ts).
        const corsHeaders: Record<string, string> = corsHeadersForRequest(req, this.originPolicy, 'GET, OPTIONS', 'Authorization, Content-Type');
        if (req.method === 'OPTIONS') {
            res.writeHead(204, corsHeaders);
            res.end();
            return;
        }

        const PREFIX = '/api/presence/channel/';
        const rawChannel = (urlPathOnly.slice(PREFIX.length).split('?')[0] ?? '').replace(/\/+$/, '');

        let channel: string;
        try {
            channel = decodeURIComponent(rawChannel);
        } catch (_) {
            res.writeHead(400, { 'Content-Type': 'application/json', ...corsHeaders });
            res.end(JSON.stringify({ error: { code: 'BAD_REQUEST', message: 'invalid channel id encoding' } }));
            return;
        }

        if (!channel) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: { code: 'BAD_REQUEST', message: 'channel id is required' } }));
            return;
        }

        // Extract bearer token from Authorization header.
        const authHeader = (req.headers && (req.headers['authorization'] || req.headers['Authorization'])) as string | undefined;
        const bearerMatch = typeof authHeader === 'string' ? authHeader.match(/^Bearer\s+(.+)$/i) : null;
        const bearer = bearerMatch ? bearerMatch[1] : null;

        // Re-use AuthMiddleware.validateToken by handing it a request shape
        // it recognises: bearer token rides in `sec-websocket-protocol` as
        // the second comma-separated value, matching the WS upgrade path.
        // This means SKIP_AUTH dev bypass + JWKS verification both
        // automatically apply — no duplicate auth code on this route.
        if (!bearer && !skipAuthEnabled()) {
            res.writeHead(401, { 'Content-Type': 'application/json', ...corsHeaders });
            res.end(JSON.stringify({ error: { code: 'AUTH_TOKEN_MISSING', message: 'Bearer token required' } }));
            return;
        }

        let snapshotUser: any = null;
        try {
            const fakeReq: any = {
                headers: {
                    'sec-websocket-protocol': bearer ? `bearer-token-v1, ${bearer}` : '',
                },
                url: req.url,
            };
            snapshotUser = await this.authMiddleware.validateToken(fakeReq);
        } catch (err: any) {
            const status = (err && err.statusCode) || 401;
            const code = (err && err.code) || 'AUTH_FAILED';
            const message = (err && err.message) || 'Authentication failed';
            res.writeHead(status, { 'Content-Type': 'application/json', ...corsHeaders });
            res.end(JSON.stringify({ error: { code, message } }));
            return;
        }

        // NFR #7: a document's roster is for readers of the document.
        const docAccess = getDocumentPresenceAccess();
        const docId = channel.startsWith('doc:') ? documentOfPresenceChannel(channel) : null;
        const nodeRule = workNodeRuleOf(channel);
        const nodeAccess = getWorkNodePresenceAccess();
        if (nodeRule !== undefined && !(nodeAccess && await nodeAccess.authorize(snapshotUser, channel))) {
            res.writeHead(403, { 'Content-Type': 'application/json', ...corsHeaders });
            res.end(JSON.stringify({ error: { code: 'AUTHZ_CHANNEL_DENIED', message: 'No permission for this node' } }));
            return;
        }
        if (docAccess && docId && !(await docAccess.authorize(snapshotUser, docId))) {
            res.writeHead(403, { 'Content-Type': 'application/json', ...corsHeaders });
            res.end(JSON.stringify({ error: { code: 'AUTHZ_CHANNEL_DENIED', message: 'No permission for this document' } }));
            return;
        }
        // NFR #176: every other channel takes the rule presence.subscribe runs
        // (org gate, claims) — before, any room/DM/other-org roster was open.
        if (!docId && nodeRule === undefined) {
            const presenceDenial = this._browserChannelDenial(snapshotUser, channel);
            if (presenceDenial) {
                res.writeHead(403, { 'Content-Type': 'application/json', ...corsHeaders });
                res.end(JSON.stringify({ error: { code: 'AUTHZ_CHANNEL_DENIED', message: presenceDenial } }));
                return;
            }
        }

        // Service availability check.
        const presenceService = this.services && this.services.get
            ? this.services.get('presence')
            : null;
        if (!presenceService) {
            res.writeHead(503, { 'Content-Type': 'application/json', ...corsHeaders });
            res.end(JSON.stringify({ error: { code: 'SERVICE_UNAVAILABLE', message: 'presence service not available' } }));
            return;
        }

        let presence: any[];
        try {
            // Prefer the public getter; fall back to the underscore helper
            // for any historical instance that didn't expose the alias.
            if (typeof presenceService.getMergedChannelPresence === 'function') {
                presence = presenceService.getMergedChannelPresence(channel) || [];
            } else if (typeof presenceService._mergedChannelPresence === 'function') {
                presence = presenceService._mergedChannelPresence(channel) || [];
            } else if (typeof presenceService.getChannelPresence === 'function') {
                presence = presenceService.getChannelPresence(channel) || [];
            } else {
                presence = [];
            }
        } catch (err: any) {
            this.logger.error('[presence-snapshot] read failed', { channel, error: err && err.message });
            res.writeHead(500, { 'Content-Type': 'application/json', ...corsHeaders });
            res.end(JSON.stringify({ error: { code: 'INTERNAL_ERROR', message: 'failed to read presence' } }));
            return;
        }

        res.writeHead(200, {
            'Content-Type': 'application/json',
            // Disable caching — presence is liveness data; any caching at
            // the browser or intermediary would defeat the whole point of
            // this endpoint (eliminate the WS-subscribe-race stale roster).
            'Cache-Control': 'no-store',
            ...corsHeaders,
        });
        res.end(JSON.stringify({ channel, presence }));
    }

    /**
     * GET /api/calls/active — resume-call-on-refresh data source.
     *
     * Auth: Cognito ID token via `Authorization: Bearer <token>`. Same
     * bearer-on-fake-ws-protocol trick as handlePresenceChannelSnapshot
     * so SKIP_AUTH dev bypass + JWKS verification stay in one place.
     *
     * The handler is intentionally thin — buildResumeList in
     * resume-route.ts does the work and is the unit-testable surface.
     * This server hook only does CORS + bearer extraction + dispatch.
     */
    async handleActiveCallsResume(req: any, res: any): Promise<void> {
        // Package 17: allowlisted origins only (edge-policy.ts).
        const corsHeaders: Record<string, string> = corsHeadersForRequest(req, this.originPolicy, 'GET, OPTIONS', 'Authorization, Content-Type');
        if (req.method === 'OPTIONS') {
            res.writeHead(204, corsHeaders);
            res.end();
            return;
        }

        const authHeader = (req.headers && (req.headers['authorization'] || req.headers['Authorization'])) as string | undefined;
        const bearerMatch = typeof authHeader === 'string' ? authHeader.match(/^Bearer\s+(.+)$/i) : null;
        const bearer = bearerMatch ? bearerMatch[1] : null;

        if (!bearer && !skipAuthEnabled()) {
            res.writeHead(401, { 'Content-Type': 'application/json', ...corsHeaders });
            res.end(JSON.stringify({ error: { code: 'AUTH_TOKEN_MISSING', message: 'Bearer token required' } }));
            return;
        }

        let authedUserId: string;
        try {
            const fakeReq: any = {
                headers: {
                    'sec-websocket-protocol': bearer ? `bearer-token-v1, ${bearer}` : '',
                },
                url: req.url,
            };
            const userContext = await this.authMiddleware.validateToken(fakeReq);
            authedUserId = userContext.userId;
        } catch (err: any) {
            const status = (err && err.statusCode) || 401;
            const code = (err && err.code) || 'AUTH_FAILED';
            const message = (err && err.message) || 'Authentication failed';
            res.writeHead(status, { 'Content-Type': 'application/json', ...corsHeaders });
            res.end(JSON.stringify({ error: { code, message } }));
            return;
        }

        const callService: any = this.services && this.services.get
            ? this.services.get('call')
            : null;
        const stateStore: any = callService && typeof callService.getResumableStateStore === 'function'
            ? callService.getResumableStateStore()
            : null;

        try {
            await handleActiveCallsRequest(
                req,
                res,
                authedUserId,
                {
                    stateStore,
                    messageRouter: this.messageRouter as any,
                    logger: this.logger,
                },
                corsHeaders,
            );
        } catch (err: any) {
            respondStoreFailure(res, err, {
                logTag: '[active-calls] handler threw',
                internalMessage: 'failed to read active calls',
                corsHeaders,
                logger: this.logger,
            });
        }
    }

    /**
     * Shared browser-route plumbing: CORS + OPTIONS short-circuit + bearer
     * auth via the fake-WS-protocol trick (see handlePresenceChannelSnapshot).
     * Responds and returns null on any failure; returns the authenticated
     * userId on success.
     */
    /**
     * NFR #176: the channel rule the WS join/subscribe applies
     * (checkChannelPermission: JWT channels claim, org gate, run channels),
     * for the browser HTTP routes that read or change one channel. Null when
     * allowed, else the refusal message.
     */
    private _browserChannelDenial(userContext: any, channel: string): string | null {
        return browserChannelDenial(userContext, channel, this.logger, this.metricsCollector);
    }

    private async _authBrowserRoute(req: any, res: any): Promise<{ userId: string; userContext: any; corsHeaders: Record<string, string> } | null> {
        // Package 17: allowlisted origins only (edge-policy.ts).
        const corsHeaders: Record<string, string> = corsHeadersForRequest(req, this.originPolicy, 'GET, POST, PATCH, DELETE, OPTIONS', 'Authorization, Content-Type');
        if (req.method === 'OPTIONS') {
            res.writeHead(204, corsHeaders);
            res.end();
            return null;
        }
        const authHeader = (req.headers && (req.headers['authorization'] || req.headers['Authorization'])) as string | undefined;
        const bearerMatch = typeof authHeader === 'string' ? authHeader.match(/^Bearer\s+(.+)$/i) : null;
        const bearer = bearerMatch ? bearerMatch[1] : null;
        if (!bearer && !skipAuthEnabled()) {
            res.writeHead(401, { 'Content-Type': 'application/json', ...corsHeaders });
            res.end(JSON.stringify({ error: { code: 'AUTH_TOKEN_MISSING', message: 'Bearer token required' } }));
            return null;
        }
        try {
            const fakeReq: any = {
                headers: {
                    'sec-websocket-protocol': bearer ? `bearer-token-v1, ${bearer}` : '',
                },
                url: req.url,
            };
            const userContext = await this.authMiddleware.validateToken(fakeReq);
            return { userId: userContext.userId, userContext, corsHeaders };
        } catch (err: any) {
            const status = (err && err.statusCode) || 401;
            const code = (err && err.code) || 'AUTH_FAILED';
            const message = (err && err.message) || 'Authentication failed';
            res.writeHead(status, { 'Content-Type': 'application/json', ...corsHeaders });
            res.end(JSON.stringify({ error: { code, message } }));
            return null;
        }
    }

    /** A hashed group DM (`chat:dmg:`) that `userId` is not a recorded member of. */
    private async _dmGroupDenied(channel: string, userId: string): Promise<boolean> {
        if (!dmGroupHashOf(channel)) return false;
        const members = (await this._dmGroups?.members(channel)) ?? null;
        return !members || !members.includes(userId);
    }

    /**
     * POST /api/chat/dm-groups `{ members: string[] }` — open a DM with these
     * people (the caller is always one of them). Answers the canonical
     * channel. A group large enough to be named by a hash (`chat:dmg:`) has
     * its member list recorded in chat-conversations, so the chat and call
     * services can admit its members (realtime-modules resolveDmGroupMembers).
     * Idempotent: the same people always get the same channel. Membership
     * cannot be forged: a list is only accepted when it hashes to the name.
     */
    async handleCreateDmGroup(req: any, res: any): Promise<void> {
        const auth = await this._authBrowserRoute(req, res);
        if (!auth) return;
        const send = (status: number, body: unknown) => {
            res.writeHead(status, { 'Content-Type': 'application/json', ...auth.corsHeaders });
            res.end(JSON.stringify(body));
        };
        if (!this._dmGroups) return send(503, { error: { code: 'SERVICE_UNAVAILABLE', message: 'chat is not enabled' } });
        let body: any;
        try {
            body = await this._readJsonBody(req);
        } catch (err: any) {
            return send(err?.statusCode === 413 ? 413 : 400, { error: { code: 'BAD_REQUEST', message: err?.message || 'invalid body' } });
        }
        try {
            const created = await this._dmGroups.create(auth.userId, body?.members);
            return send(created.stored ? 201 : 200, { channel: created.channel, members: created.members });
        } catch (err: any) {
            if (err instanceof DmGroupError) {
                return send(err.statusCode, { error: { code: err.statusCode === 503 ? 'SERVICE_UNAVAILABLE' : 'BAD_REQUEST', message: err.message } });
            }
            respondStoreFailure(res, err, {
                logTag: '[chat-dm-groups] create failed',
                internalMessage: 'failed to create the conversation',
                corsHeaders: auth.corsHeaders,
                logger: this.logger,
            });
        }
    }

    /**
     * GET /api/chat/conversations — the authed user's DM threads, newest
     * activity first (peers, preview, lastMessageAt). Backed by the
     * chat-conversations index the ChatService onDmMessage seam maintains.
     * Browser-facing (bearer JWT) and strictly self-scoped: the userId is
     * ALWAYS the authenticated subject, never a query param.
     */
    async handleChatConversations(req: any, res: any): Promise<void> {
        const auth = await this._authBrowserRoute(req, res);
        if (!auth) return;
        const store = this._conversationsStore;
        if (!store) {
            res.writeHead(503, { 'Content-Type': 'application/json', ...auth.corsHeaders });
            res.end(JSON.stringify({ error: { code: 'SERVICE_UNAVAILABLE', message: 'conversations index not available' } }));
            return;
        }
        try {
            const items = await store.listForUser(auth.userId);
            res.writeHead(200, { 'Content-Type': 'application/json', ...auth.corsHeaders });
            res.end(JSON.stringify({ items }));
        } catch (err: any) {
            respondStoreFailure(res, err, {
                logTag: '[chat-conversations] read failed',
                internalMessage: 'failed to read conversations',
                corsHeaders: auth.corsHeaders,
                logger: this.logger,
            });
        }
    }

    /**
     * PATCH /api/chat/conversations/:channel — this person's own view of one
     * conversation: `{ pinned?, muted?, mutedUntil?, unreadFrom?, section? }`.
     *
     * Self-scoped in the strong sense: the row written is always
     * (authenticated subject, channel), so there is no way to pin or mute a
     * thread on someone else's behalf, and no membership check is needed —
     * muting a channel you cannot read changes nothing anyone else can see.
     * The channel segment arrives URL-encoded (`room%3Adesign`).
     */
    async handleChatConversationState(req: any, res: any, urlPathOnly: string): Promise<void> {
        const auth = await this._authBrowserRoute(req, res);
        if (!auth) return;
        const fail = (status: number, code: string, message: string) => {
            res.writeHead(status, { 'Content-Type': 'application/json', ...auth.corsHeaders });
            res.end(JSON.stringify({ error: { code, message } }));
        };

        const store = this._conversationsStore;
        if (!store) return fail(503, 'SERVICE_UNAVAILABLE', 'conversations index not available');

        const raw = urlPathOnly.slice('/api/chat/conversations/'.length);
        let channel = '';
        try { channel = decodeURIComponent(raw); } catch { channel = ''; }
        if (!channel) return fail(400, 'BAD_REQUEST', 'channel is required');

        let body: any;
        try {
            body = await this._readJsonBody(req);
        } catch (err: any) {
            return fail(err?.statusCode === 413 ? 413 : 400, 'BAD_REQUEST', err?.message || 'invalid body');
        }

        const parsed = parseConversationPatch(body);
        if ('error' in parsed) return fail(400, 'BAD_REQUEST', parsed.error);

        try {
            let conversation;
            if (parsed.patch.pinned !== undefined) {
                conversation = await store.setPinned(auth.userId, channel, parsed.patch.pinned);
            }
            if (parsed.patch.mutedUntil !== undefined) {
                conversation = await store.setMuted(auth.userId, channel, parsed.patch.mutedUntil);
            }
            if (parsed.patch.unreadFrom !== undefined) {
                conversation = await store.setUnreadFrom(auth.userId, channel, parsed.patch.unreadFrom);
            }
            if (parsed.patch.section !== undefined) {
                conversation = await store.setSection(auth.userId, channel, parsed.patch.section);
            }
            res.writeHead(200, { 'Content-Type': 'application/json', ...auth.corsHeaders });
            res.end(JSON.stringify({ conversation }));
        } catch (err: any) {
            respondStoreFailure(res, err, {
                logTag: '[chat-conversations] state write failed',
                internalMessage: 'failed to update the conversation',
                corsHeaders: auth.corsHeaders,
                logger: this.logger,
                logContext: { channel },
            });
        }
    }

    /**
     * /api/chat/pins?channel=… — the channel's pinned messages.
     *
     *   GET    → { channel, pins: PinnedMessage[] }   newest pin first
     *   POST   → pin       body { channel, messageId, text, author, sentAt? }
     *   DELETE → unpin     body { channel, messageId }
     *
     * A pin is CHANNEL state rather than message content: anyone in the
     * channel can pin anyone's message, and unpinning is not restricted to
     * whoever pinned it — a pin the room has moved past should be clearable
     * by the room. `pinnedBy` is always the authenticated subject, never a
     * field the caller supplies.
     *
     * `sentAt` — when the message was SENT — is the caller's to supply and
     * optional. The client is holding the message it is pinning; the gateway
     * is not, and would have to re-read the transcript to learn the time. It
     * does not fall back to `now`: that is the pinning clock wearing the
     * message's label, and the panel already has to render old pins, written
     * before the field existed, without one.
     */
    async handleChatPins(req: any, res: any): Promise<void> {
        const auth = await this._authBrowserRoute(req, res);
        if (!auth) return;

        const store = this._pinsStore;
        if (!store) {
            res.writeHead(503, { 'Content-Type': 'application/json', ...auth.corsHeaders });
            res.end(JSON.stringify({ error: { code: 'SERVICE_UNAVAILABLE', message: 'pin index not available' } }));
            return;
        }

        const fail = (status: number, code: string, message: string) => {
            res.writeHead(status, { 'Content-Type': 'application/json', ...auth.corsHeaders });
            res.end(JSON.stringify({ error: { code, message } }));
        };

        // Membership is the same rule chat history uses: a DM is private to
        // the people named in its channel; everything else needs only a login.
        // NFR #176: plus the channel rule every WS join runs — before, any
        // non-DM channel (another org's, a closed room's) was open here.
        const authorizedForChannel = async (channel: string): Promise<boolean> =>
            (!channel.startsWith('chat:dm:') || channel.split(':').slice(2).includes(auth.userId))
            && !(await this._dmGroupDenied(channel, auth.userId))
            && this._browserChannelDenial(auth.userContext, channel) === null;

        if (req.method === 'GET') {
            const channel = new URL(req.url ?? '', 'http://x').searchParams.get('channel') ?? '';
            if (!channel) return fail(400, 'BAD_REQUEST', 'channel is required');
            if (!(await authorizedForChannel(channel))) {
                return fail(403, 'CHAT_DM_FORBIDDEN', 'not a member of this conversation');
            }
            try {
                const pins = await store.list(channel);
                res.writeHead(200, { 'Content-Type': 'application/json', ...auth.corsHeaders });
                res.end(JSON.stringify({ channel, pins }));
            } catch (err: any) {
                respondStoreFailure(res, err, {
                    logTag: '[chat-pins] read failed',
                    internalMessage: 'failed to read pins',
                    corsHeaders: auth.corsHeaders,
                    logger: this.logger,
                    logContext: { channel },
                });
            }
            return;
        }

        let body: any;
        try {
            body = await this._readJsonBody(req);
        } catch (err: any) {
            return fail(err?.statusCode === 413 ? 413 : 400, 'BAD_REQUEST', err?.message || 'invalid body');
        }

        const channel = typeof body?.channel === 'string' ? body.channel : '';
        const messageId = typeof body?.messageId === 'string' ? body.messageId : '';
        if (!channel || !messageId) return fail(400, 'BAD_REQUEST', 'channel and messageId are required');
        if (!(await authorizedForChannel(channel))) {
            return fail(403, 'CHAT_DM_FORBIDDEN', 'not a member of this conversation');
        }

        try {
            if (req.method === 'POST') {
                const pin = await store.pin({
                    channelId: channel,
                    messageId,
                    pinnedBy: auth.userId,
                    text: typeof body.text === 'string' ? body.text : '',
                    author: typeof body.author === 'string' ? body.author : '',
                    sentAt: typeof body.sentAt === 'string' ? body.sentAt : undefined,
                });
                res.writeHead(200, { 'Content-Type': 'application/json', ...auth.corsHeaders });
                res.end(JSON.stringify({ pin }));
            } else {
                await store.unpin(channel, messageId);
                res.writeHead(200, { 'Content-Type': 'application/json', ...auth.corsHeaders });
                res.end(JSON.stringify({ ok: true }));
            }
        } catch (err: any) {
            respondStoreFailure(res, err, {
                logTag: '[chat-pins] write failed',
                internalMessage: 'failed to update pins',
                corsHeaders: auth.corsHeaders,
                logger: this.logger,
                logContext: { channel, messageId },
            });
        }
    }

    /**
     * Collect and parse a JSON request body, capped at 256 KiB. Rejects with
     * a `statusCode`-carrying error so callers map the two failure kinds
     * (too big / not JSON) onto different responses.
     */
    _readJsonBody(req: any, maxBytes = 256 * 1024): Promise<any> {
        return new Promise((resolve, reject) => {
            const chunks: Buffer[] = [];
            let received = 0;
            let tooLarge = false;
            req.on('data', (chunk: Buffer) => {
                if (tooLarge) return;
                received += chunk.length;
                if (received > maxBytes) {
                    tooLarge = true;
                    return;
                }
                chunks.push(chunk);
            });
            req.on('error', reject);
            req.on('end', () => {
                if (tooLarge) {
                    const err: any = new Error('payload too large');
                    err.statusCode = 413;
                    reject(err);
                    return;
                }
                const raw = Buffer.concat(chunks).toString('utf8').trim();
                if (!raw) return resolve({});
                try {
                    resolve(JSON.parse(raw));
                } catch {
                    reject(new Error('body must be JSON'));
                }
            });
        });
    }

    /**
     * GET /api/chat/channel/:channel/history?limit=N — browser-facing chat
     * history (the legacy /api/chat/:channel/history is HMAC service-auth
     * only). Authz: `chat:dm:*` channels require the authed user to be a
     * member (parsed from the channel name); other channels need only a
     * valid login. Delegates to ChatService.getChannelHistory (LRU → DDB).
     */
    async handleChatChannelHistorySnapshot(req: any, res: any, urlPathOnly: string): Promise<void> {
        const auth = await this._authBrowserRoute(req, res);
        if (!auth) return;
        const PREFIX = '/api/chat/channel/';
        const rest = urlPathOnly.slice(PREFIX.length).replace(/\/history\/?$/, '');
        let channel: string;
        try {
            channel = decodeURIComponent(rest);
        } catch {
            res.writeHead(400, { 'Content-Type': 'application/json', ...auth.corsHeaders });
            res.end(JSON.stringify({ error: { code: 'BAD_REQUEST', message: 'invalid channel encoding' } }));
            return;
        }
        if (!channel) {
            res.writeHead(400, { 'Content-Type': 'application/json', ...auth.corsHeaders });
            res.end(JSON.stringify({ error: { code: 'BAD_REQUEST', message: 'channel is required' } }));
            return;
        }
        if (channel.startsWith('chat:dm:') || dmGroupHashOf(channel)) {
            const members = channel.startsWith('chat:dm:')
                ? channel.split(':').slice(2)
                : ((await this._dmGroups?.members(channel)) ?? []);
            if (!members.includes(auth.userId)) {
                res.writeHead(403, { 'Content-Type': 'application/json', ...auth.corsHeaders });
                res.end(JSON.stringify({ error: { code: 'CHAT_DM_FORBIDDEN', message: 'not a member of this conversation' } }));
                return;
            }
        }
        // NFR #176: the channel rule the WS chat.join runs (org gate, claims).
        const historyDenial = this._browserChannelDenial(auth.userContext, channel);
        if (historyDenial) {
            res.writeHead(403, { 'Content-Type': 'application/json', ...auth.corsHeaders });
            res.end(JSON.stringify({ error: { code: 'AUTHZ_CHANNEL_DENIED', message: historyDenial } }));
            return;
        }
        const chatService: any = this.services && this.services.get ? this.services.get('chat') : null;
        if (!chatService || typeof chatService.getChannelHistory !== 'function') {
            res.writeHead(503, { 'Content-Type': 'application/json', ...auth.corsHeaders });
            res.end(JSON.stringify({ error: { code: 'SERVICE_UNAVAILABLE', message: 'chat service not available' } }));
            return;
        }
        try {
            const q = new URL(req.url ?? '', 'http://x').searchParams;
            const limit = Math.min(Math.max(parseInt(q.get('limit') ?? '50', 10) || 50, 1), 200);
            // For THIS person: a closed channel shows a non-member nothing,
            // and a member only what is after their history floor.
            const messages = typeof chatService.getChannelHistoryFor === 'function'
                ? await chatService.getChannelHistoryFor(auth.userId, channel, limit)
                : await chatService.getChannelHistory(channel, limit);
            res.writeHead(200, { 'Content-Type': 'application/json', ...auth.corsHeaders });
            res.end(JSON.stringify({ channel, messages }));
        } catch (err: any) {
            respondStoreFailure(res, err, {
                logTag: '[chat-history-snapshot] read failed',
                internalMessage: 'failed to read history',
                corsHeaders: auth.corsHeaders,
                logger: this.logger,
                logContext: { channel },
            });
        }
    }

    /**
     * PUT/GET /api/uploads/:uploadId — gateway-native file-upload byte
     * transfer for the useFileUpload hook.
     *
     * Auth: Cognito ID token via `Authorization: Bearer <token>` — the same
     * bearer-on-fake-ws-protocol trick as handlePresenceChannelSnapshot /
     * handleActiveCallsResume, so the SKIP_AUTH dev bypass + JWKS verify
     * path stay in one place. This is a BROWSER client with a session
     * token, NOT a server caller — so it deliberately does NOT use the
     * dispatcher's HMAC service-auth.
     *
     * The streaming logic lives in upload-routes.ts (the unit-testable
     * surface); this hook does CORS + bearer extraction + dispatch only.
     */
    async handleUploadRoute(req: any, res: any, urlPathOnly: string): Promise<void> {
        // Package 17: allowlisted origins only (edge-policy.ts).
        const corsHeaders: Record<string, string> = corsHeadersForRequest(req, this.originPolicy, 'PUT, GET, OPTIONS', 'Authorization, Content-Type');
        if (req.method === 'OPTIONS') {
            res.writeHead(204, corsHeaders);
            res.end();
            return;
        }

        const uploadId = matchUploadRoute(urlPathOnly);
        if (!uploadId) {
            res.writeHead(400, { 'Content-Type': 'application/json', ...corsHeaders });
            res.end(JSON.stringify({ error: { code: 'BAD_REQUEST', message: 'invalid upload id' } }));
            return;
        }

        const deps = this._fileUploadRouteDeps;
        if (!deps) {
            res.writeHead(503, { 'Content-Type': 'application/json', ...corsHeaders });
            res.end(JSON.stringify({ error: { code: 'SERVICE_UNAVAILABLE', message: 'file-upload service not available' } }));
            return;
        }

        // Bearer extraction + validation (same model as the other
        // browser-facing routes). Both PUT and GET require auth.
        const authHeader = (req.headers && (req.headers['authorization'] || req.headers['Authorization'])) as string | undefined;
        const bearerMatch = typeof authHeader === 'string' ? authHeader.match(/^Bearer\s+(.+)$/i) : null;
        const bearer = bearerMatch ? bearerMatch[1] : null;
        if (!bearer && !skipAuthEnabled()) {
            res.writeHead(401, { 'Content-Type': 'application/json', ...corsHeaders });
            res.end(JSON.stringify({ error: { code: 'AUTH_TOKEN_MISSING', message: 'Bearer token required' } }));
            return;
        }

        let authedUserId = 'anonymous';
        let callerOrgId: string | null = null;
        let documentGrantToken: string | undefined;
        try {
            const fakeReq: any = {
                headers: { 'sec-websocket-protocol': bearer ? `bearer-token-v1, ${bearer}` : '' },
                url: req.url,
            };
            const userContext = await this.authMiddleware.validateToken(fakeReq);
            authedUserId = (userContext && userContext.userId) || 'anonymous';
            callerOrgId = (userContext && userContext.orgId) || null;
            documentGrantToken = userContext?.documentGrantToken;
        } catch (err: any) {
            const status = (err && err.statusCode) || 401;
            const code = (err && err.code) || 'AUTH_FAILED';
            const message = (err && err.message) || 'Authentication failed';
            res.writeHead(status, { 'Content-Type': 'application/json', ...corsHeaders });
            res.end(JSON.stringify({ error: { code, message } }));
            return;
        }

        // ---- structural tenant isolation ------------------------------------
        // The upload id IS `<tenant>|<uuid>`, so a cross-tenant request is
        // detectable before any storage is touched: the caller's tenant either
        // is the key's tenant or it isn't. This runs ahead of the per-upload
        // ownership/membership checks in the handlers because those consult
        // the row, and reading another tenant's row to decide you may not read
        // it is exactly the shape of leak the key convention removes.
        //
        // 404, not 403: a 403 confirms that this id exists, which tells a
        // caller in tenant A something true about tenant B.
        const callerTenant = (() => {
            try { return tenantOf(callerOrgId); } catch { return tenantOf(null); }
        })();
        if (uploadId.includes('|') && !keyBelongsTo(uploadId, callerTenant)) {
            this.logger.warn('[upload-route] cross-tenant access refused', {
                uploadId, caller: authedUserId, callerTenant,
            });
            res.writeHead(404, { 'Content-Type': 'application/json', ...corsHeaders });
            res.end(JSON.stringify({ error: { code: 'UPLOAD_NOT_FOUND', message: 'no upload for this id' } }));
            return;
        }

        const scopedDeps = { ...deps, ...(documentGrantToken || !insecureDevMode() ? {
            authorizeUpload: async (row: { channel: string }, operation: 'read' | 'edit') => {
                if (!documentGrantToken) return row.channel.startsWith('doc:') ? false : undefined;
                return authorizeDocumentTokenOperation(documentGrantToken, row.channel, operation);
            },
        } : {}) };
        try {
            if (req.method === 'PUT') {
                await handleUploadPut(req, res, uploadId, authedUserId, scopedDeps, corsHeaders);
            } else {
                await handleUploadGet(req, res, uploadId, authedUserId, scopedDeps, corsHeaders);
            }
        } catch (err: any) {
            this.logger.error('[upload-route] handler threw', { uploadId, method: req.method, error: err && err.message });
            if (!res.headersSent) {
                res.writeHead(500, { 'Content-Type': 'application/json', ...corsHeaders });
                res.end(JSON.stringify({ error: { code: 'INTERNAL_ERROR', message: 'upload route failed' } }));
            }
        }
    }

    _attachPresenceRegistryWhenReady(): void {
        // eslint-disable-next-line global-require
        const { getRoomOwnershipService } = require('./services/room-ownership-service');
        Promise.resolve()
            .then(() => getRoomOwnershipService({
                logger: this.logger,
                bootstrapOptions: { redisClient: this.redisPublisher },
            }))
            .then((svc: any) => {
                const registry = svc && svc.presenceRegistry ? svc.presenceRegistry : null;
                if (!registry) {
                    this.logger.debug && this.logger.debug(
                        'Presence shadow-write registry unavailable (flag off or bootstrap returned null); skipping',
                    );
                    return;
                }
                const presenceService = this.services && this.services.get
                    ? this.services.get('presence')
                    : null;
                if (!presenceService || typeof presenceService.setPresenceRegistry !== 'function') {
                    this.logger.debug && this.logger.debug(
                        'Presence service not present or missing setPresenceRegistry(); skipping',
                    );
                    return;
                }
                presenceService.setPresenceRegistry(registry);
                this.logger.info('✅ Presence shadow-write registry attached');
            })
            .catch((err: any) => {
                this.logger.warn && this.logger.warn(
                    'Failed to attach presence shadow-write registry',
                    { error: err && err.message },
                );
            });
    }

    _attachPeerMessagingWhenReady(): void {
        // eslint-disable-next-line global-require
        const { getRoomOwnershipService } = require('./services/room-ownership-service');
        Promise.resolve()
            .then(() => getRoomOwnershipService({
                logger: this.logger,
                // PR-W2.6 — RedisPeerRegister piggybacks on the gateway's
                // existing Redis connection. Falls back to null cleanly
                // when Redis isn't connected (e.g. standalone-mode boot).
                bootstrapOptions: { redisClient: this.redisPublisher },
            }))
            .then((svc: any) => {
                // PR-W2.2: publish the resolved singleton to the late-bound
                // ref so the CRDT snapshot ownership gate can consult it on
                // every periodic write tick. Done before any attach calls so
                // gate checks are unblocked at the earliest possible moment.
                if (this._roomOwnershipSvcRef) {
                    this._roomOwnershipSvcRef.current = svc || null;
                }

                // PR-W2.4 wire-up (hub#1393): now that ownership has resolved,
                // construct the per-sweeper leader instances and arm them via
                // fire-and-forget `.claim()`. CallService and PresenceService
                // already captured closures over `this._sweeperLeaders` at
                // construction time, so the gate self-arms the moment we
                // populate these refs — no setter / re-attach needed. When
                // the ownership flag is OFF the helper's `isOwnershipActive`
                // is false and `isLeader()` returns true unconditionally, so
                // populating the refs at N=1 is a no-op for behaviour.
                if (svc) {
                    try {
                        this._sweeperLeaders.call = createSweeperLeader({
                            ownershipService: svc,
                            sentinel: SWEEPER_SENTINELS.CALL_INVITE,
                            logger: this.logger,
                        });
                        this._sweeperLeaders.presence = createSweeperLeader({
                            ownershipService: svc,
                            sentinel: SWEEPER_SENTINELS.PRESENCE_STALE,
                            logger: this.logger,
                        });
                        // Fire-and-forget claim — the helper logs claim
                        // failures and the next tick will re-evaluate
                        // ownership anyway, so a transient claim error
                        // doesn't need to block boot.
                        this._sweeperLeaders.call.claim().catch(() => { /* logged in helper */ });
                        this._sweeperLeaders.presence.claim().catch(() => { /* logged in helper */ });
                        this.logger.info('✅ Sweeper-leader gates armed (call-sweep + presence-sweep)');
                    } catch (err: any) {
                        this.logger.warn(
                            '[sweeper-leader] failed to arm sweeper-leader gates',
                            { error: err && err.message },
                        );
                    }
                }

                if (svc && this.messageRouter
                    && typeof this.messageRouter.attachRoomOwnership === 'function') {
                    this.messageRouter.attachRoomOwnership(svc);
                }

                // F21 — OwnershipCleanupCoordinator.start() was never called
                // anywhere, so every registered cleanup handler (chat buffer
                // flush, cursor/reaction room cleanup, etc. — registered
                // earlier at service-init time in initializeServices()) was
                // inert: nothing ever subscribed to ownership:lost/gained.
                // `svc` here is the properly-awaited RoomOwnershipService (or
                // NullRoomOwnershipService when the flag is off) — pass it in
                // so getOwnershipCleanupCoordinator() either creates the
                // singleton with it directly, or (far more likely, since
                // chat/cursor/reaction-service construction runs earlier and
                // synchronously) rewires the already-created singleton off
                // its synchronous placeholder onto this real service. Either
                // way start() below is what actually subscribes.
                try {
                    // eslint-disable-next-line global-require
                    const { getOwnershipCleanupCoordinator } = require('./services/ownership-cleanup-coordinator');
                    const coordinator = getOwnershipCleanupCoordinator({
                        ownershipService: svc,
                        logger: this.logger,
                    });
                    coordinator.start();
                    this._ownershipCleanupCoordinator = coordinator;
                    this.logger.info('✅ Ownership-cleanup coordinator started');
                } catch (err: any) {
                    this.logger.warn(
                        '[ownership-cleanup] failed to start coordinator',
                        { error: err && err.message },
                    );
                }

                // PR-W1.5 follow-up: hand the ClusterManager + the configured
                // size to NodeManager so the readiness probe gate can know
                // whether to wait for cluster JOIN + peer visibility. When
                // the flag is off (`NullRoomOwnershipService`) both fields
                // are null/1, and the probe collapses to the single-node
                // HTTP-readiness gate.
                if (this.nodeManager
                    && typeof this.nodeManager.attachClusterManager === 'function') {
                    this.nodeManager.attachClusterManager(
                        svc && svc.clusterManager ? svc.clusterManager : null,
                        svc && svc.expectedClusterSize ? svc.expectedClusterSize : 1,
                    );
                }
                // PR-W3.4 — wire RedisPeerRegister into NodeManager so the
                // cluster-health snapshot can cross-check gossip against
                // the Redis-backed peer set, then start the periodic
                // refresh sweep. Safe at single-node / null-register:
                // attachPeerRegister(null) leaves redisPeers=0 and N=1
                // collapses to trivially healthy.
                if (this.nodeManager
                    && typeof this.nodeManager.attachPeerRegister === 'function') {
                    this.nodeManager.attachPeerRegister(
                        svc && (svc as any).peerRegister ? (svc as any).peerRegister : null,
                    );
                }
                if (this.nodeManager
                    && typeof this.nodeManager.startClusterHealthSweep === 'function') {
                    this.nodeManager.startClusterHealthSweep();
                }

                const peerMessaging = svc && typeof svc.getPeerMessaging === 'function'
                    ? svc.getPeerMessaging()
                    : null;
                if (!peerMessaging) {
                    this.logger.debug && this.logger.debug(
                        'PeerMessaging unavailable (ownership routing disabled or older distributed-core); peer receive-side fan-out skipped',
                    );
                    return;
                }
                if (!this.messageRouter || typeof this.messageRouter.attachPeerMessaging !== 'function') {
                    this.logger.warn && this.logger.warn(
                        'message-router missing attachPeerMessaging(); peer receive-side fan-out skipped',
                    );
                    return;
                }
                this.messageRouter.attachPeerMessaging(peerMessaging);
                this.logger.info(
                    '✅ Peer-addressed channel receive-side fan-out wired (DC-PIPELINE-7)',
                );
            })
            .catch((err: any) => {
                this.logger.warn && this.logger.warn(
                    'Failed to attach PeerMessaging for receive-side fan-out',
                    { error: err && err.message },
                );
            });
    }

    async cleanup(): Promise<void> {
        this.logger.info('Cleaning up WebSocket server...');

        if (this.metricsCollector) {
            await this.metricsCollector.flush();
        }

        if (this.metricsInterval) {
            await this.metricsInterval.stop();
            this.metricsInterval = null;
        }

        if (this._pipelineMqFanout) {
            this._pipelineMqFanout.stop();
            this._pipelineMqFanout = null;
        }

        if (this._pipelineEventBusSubscriber) {
            try {
                await this._pipelineEventBusSubscriber.stop();
                this._pipelineEventBusSubscriber = null;
            } catch (err: any) {
                this.logger.warn('Error stopping pipeline event-bus subscriber:', err.message);
            }
        }

        if (this._pipelineRelayStop) {
            try {
                // start() resolves to { stop }; older callers stored a bare function.
                const relay = await this._pipelineRelayStop;
                if (typeof relay === 'function') await relay();
                else if (relay && typeof relay.stop === 'function') await relay.stop();
                this._pipelineRelayStop = null;
            } catch (err: any) {
                this.logger.warn('Error stopping pipeline relay:', err.message);
            }
        }

        if (this.pipelineBridge) {
            try {
                this.pipelineBridge.stop();
            } catch (err: any) {
                this.logger.warn('Error stopping pipeline bridge:', err.message);
            }
        }
        if (this._pipelineRunMetaKv) {
            try { await this._pipelineRunMetaKv.quit(); } catch (_e) { /* already closed */ }
        }

        for (const [, { ws }] of this.connections) {
            if (ws.readyState === (WebSocket as any).OPEN) {
                ws.close(1001, 'Server shutting down');
            }
        }

        if (this.messageRouter) {
            await this.messageRouter.cleanup();
        }

        if (this.pubSub) {
            try {
                await this.pubSub.stop();
                this.pubSub = null;
            } catch (err: any) {
                this.logger.warn('Error stopping RedisPubSubManager:', err.message);
            }
        }

        if (this.redisPublisher) {
            try {
                await this.redisPublisher.quit();
            } catch (error: any) {
                if (error.name !== 'ClientClosedError') {
                    this.logger.warn('Error closing Redis publisher:', error.message);
                }
            }
        }
        if (this.redisSubscriber) {
            try {
                await this.redisSubscriber.quit();
            } catch (error: any) {
                if (error.name !== 'ClientClosedError') {
                    this.logger.warn('Error closing Redis subscriber:', error.message);
                }
            }
        }

        if (typeof this._eventCatalogShutdown === 'function') {
            try {
                await this._eventCatalogShutdown();
                this._eventCatalogShutdown = null;
            } catch (err: any) {
                this.logger.warn('Error shutting down event-catalog:', err.message);
            }
        }

        if (this.httpServer) {
            this.httpServer.close();
        }

        this.logger.info('WebSocket server cleanup completed');
    }

    async shutdown(): Promise<void> {
        this.logger.info('🛑 Shutting down WebSocket server...');

        if (this._livenessInterval) {
            try { clearInterval(this._livenessInterval); } catch (_) { /* noop */ }
            this._livenessInterval = null;
        }

        try {
            if (this._pipelineEventBusSubscriber) {
                try {
                    await this._pipelineEventBusSubscriber.stop();
                    this._pipelineEventBusSubscriber = null;
                } catch (err: any) {
                    this.logger.warn('Error stopping pipeline event-bus subscriber during shutdown:', err.message);
                }
            }

            if (typeof this._pipelineRelayStop === 'function') {
                try {
                    await this._pipelineRelayStop();
                    this._pipelineRelayStop = null;
                } catch (err: any) {
                    this.logger.warn('Error stopping pipeline relay during shutdown:', err.message);
                }
            }

            if (this.pipelineBridge) {
                try {
                    this.pipelineBridge.stop();
                } catch (err: any) {
                    this.logger.warn('Error stopping pipeline bridge:', err.message);
                }
            }

            // F21 — SweeperLeader.release() existed but was never invoked on
            // shutdown, so a graceful pod exit left its sentinel(s) owned by
            // a now-dead node until the lease timed out, instead of handing
            // off to a peer immediately. Release both leader-election gates
            // (call-sweep, presence-sweep) up front; no-op when ownership is
            // disabled or the sentinel was never claimed.
            for (const [name, leader] of Object.entries(this._sweeperLeaders)) {
                if (!leader) continue;
                try {
                    await leader.release();
                } catch (err: any) {
                    this.logger.warn('Error releasing sweeper-leader sentinel during shutdown:', {
                        sweeper: name,
                        error: err && err.message,
                    });
                }
            }

            // F21 — stop the ownership-cleanup coordinator symmetrically
            // with the start() call in _attachPeerMessagingWhenReady(). Not
            // strictly required for correctness (the process is exiting
            // either way) but avoids a dangling event-listener warning and
            // matches every other service's stop-on-shutdown pattern here.
            if (this._ownershipCleanupCoordinator) {
                try {
                    this._ownershipCleanupCoordinator.stop();
                } catch (err: any) {
                    this.logger.warn('Error stopping ownership-cleanup coordinator during shutdown:', err && err.message);
                }
            }

            if (this.wss) {
                this.wss.clients.forEach((ws: any) => {
                    if (ws.readyState === (WebSocket as any).OPEN) {
                        ws.close(1001, 'Server shutting down');
                    }
                });
            }

            if (this.httpServer) {
                await new Promise<void>((resolve, reject) => {
                    this.httpServer.close((err: any) => {
                        if (err) reject(err);
                        else resolve();
                    });
                });
            }

            for (const [name, service] of this.services.entries()) {
                if (typeof service.shutdown === 'function') {
                    try {
                        await service.shutdown();
                    } catch (err: any) {
                        this.logger.warn('Error shutting down service', { serviceName: name, errorMessage: err && err.message });
                    }
                }
            }

            if (this._controlPlane) {
                try {
                    await this._controlPlane.stop();
                    this._controlPlane = null;
                } catch (err: any) {
                    this.logger.warn('Error stopping GatewayControlPlane during shutdown:', err.message);
                }
            }

            if (this._capabilityService) {
                try {
                    this._capabilityService.stop();
                    this._capabilityService = null;
                } catch (err: any) {
                    this.logger.warn('Error stopping CapabilityService during shutdown:', err && err.message);
                }
            }

            if (this.pubSub) {
                try {
                    await this.pubSub.stop();
                    this.pubSub = null;
                } catch (err: any) {
                    this.logger.warn('Error stopping RedisPubSubManager during shutdown:', err.message);
                }
            }

            if (this.redisPublisher) {
                try {
                    await this.redisPublisher.quit();
                } catch (error: any) {
                    if (error.name !== 'ClientClosedError') {
                        this.logger.warn('Error closing Redis publisher during shutdown:', error.message);
                    }
                }
            }
            if (this.redisSubscriber) {
                try {
                    await this.redisSubscriber.quit();
                } catch (error: any) {
                    if (error.name !== 'ClientClosedError') {
                        this.logger.warn('Error closing Redis subscriber during shutdown:', error.message);
                    }
                }
            }

            if (this.nodeManager) {
                await this.nodeManager.shutdown();
            }

            this.logger.info('✅ Server shutdown complete');
        } catch (error: any) {
            this.logger.error('❌ Error during shutdown:', error);
            throw error;
        }
    }

    async start(): Promise<void> {
        const port = config.server.port;

        // Package 17: BIND_HOST picks the listen address; unset is
        // every interface, as before. SKIP_AUTH needs it to be loopback.
        const host = resolveBindHost(process.env);
        await new Promise<void>((resolve) => {
            const onListening = () => {
                this.logger.info('HTTP server listening (initializing services)', { port, host: host ?? 'all interfaces' });
                resolve();
            };
            if (host) this.httpServer.listen(port, host, onListening);
            else this.httpServer.listen(port, onListening);
        });

        await this.initialize();

        // PR-W1.5 follow-up: flip the HTTP-ready bit AFTER initialize()
        // completes so /ready (and the readiness-probe gate on /health)
        // only turn green once the message-router, control-plane,
        // services, and cluster-bootstrap (if enabled) have all settled.
        // nodeManager is guaranteed to exist post-initialize.
        if (this.nodeManager && typeof this.nodeManager.markHttpReady === 'function') {
            this.nodeManager.markHttpReady(true);
        }

        this.logger.info('✅ All services initialized');
        this.logger.info('Health check endpoint ready', { healthUrl: `http://localhost:${port}/health` });
        this.logger.info('Readiness probe endpoint ready', { readyUrl: `http://localhost:${port}/ready` });
        this.logger.info('Node ID assigned', { nodeId: this.nodeManager.nodeId });
        this.logger.info('Enabled services', { services: config.server.enabledServices });
        this.logger.info('Redis status', { status: this.redisConnected ? 'Connected' : 'Standalone mode' });
    }
}

// Start the server
const server = new DistributedWebSocketServer();

// ---------------------------------------------------------------------------
// Graceful shutdown — service-runtime createShutdownManager (R2 bug #3)
//
// Hooks are registered in reverse drain order (LIFO: last registered = first
// to run).  Registration order below reflects "run last → run first":
//   pipeline-event-bus-subscriber (stop consuming new events first)
//   pipeline-relay → pipeline-bridge
//   websocket-clients (close 1001)
//   http-server (drain — stop accepting new requests)
//   services (registered service shutdown hooks)
//   control-plane
//   pubsub
//   node-manager
//   redis-publisher → redis-subscriber
//   event-catalog (run last → registered first)
// ---------------------------------------------------------------------------
const shutdownManager = createShutdownManager({
    logger: structuredLogger,
    budgetMs: 30_000,
    hookTimeoutMs: 10_000,
    // We bind signals manually below so SIGUSR2 is also covered.
    bindSignals: false,
});

// Register in REVERSE drain order — event-catalog runs last (registered first).
shutdownManager.register('event-catalog', async () => {
    if (typeof server._eventCatalogShutdown === 'function') {
        await server._eventCatalogShutdown();
    }
});

shutdownManager.register('redis-subscriber', async () => {
    if (server.redisSubscriber) {
        try {
            await server.redisSubscriber.quit();
        } catch (err: any) {
            if (err?.name !== 'ClientClosedError') throw err;
        }
    }
});

shutdownManager.register('redis-publisher', async () => {
    if (server.redisPublisher) {
        try {
            await server.redisPublisher.quit();
        } catch (err: any) {
            if (err?.name !== 'ClientClosedError') throw err;
        }
    }
});

// Hooks run last-registered-first, so this runs before the Redis clients
// close: the node's own cleanup needs the publisher.
shutdownManager.register('node-manager', async () => {
    if (server.nodeManager) {
        await server.nodeManager.shutdown();
    }
});

shutdownManager.register('pubsub', async () => {
    if (server.pubSub) {
        await server.pubSub.stop();
        server.pubSub = null;
    }
});

shutdownManager.register('control-plane', async () => {
    if (server._controlPlane) {
        await server._controlPlane.stop();
        server._controlPlane = null;
    }
});

shutdownManager.register('services', async () => {
    for (const [name, service] of server.services.entries()) {
        if (typeof service.shutdown === 'function') {
            try {
                await service.shutdown();
            } catch (err: any) {
                structuredLogger.warn({ serviceName: name, err }, 'Error shutting down service');
            }
        }
    }
});

shutdownManager.register('http-server', async () => {
    if (server.httpServer) {
        await drainHttpServer(server.httpServer, 10_000);
    }
});

shutdownManager.register('websocket-clients', async () => {
    if (server.wss) {
        server.wss.clients.forEach((ws: any) => {
            if (ws.readyState === (WebSocket as any).OPEN) {
                ws.close(1001, 'Server shutting down');
            }
        });
        // Brief pause to let close frames flush before HTTP drain
        await new Promise<void>((r) => setTimeout(r, 500));
    }
});

shutdownManager.register('pipeline-bridge', () => {
    if (server.pipelineBridge) {
        server.pipelineBridge.stop();
    }
});

shutdownManager.register('pipeline-relay', async () => {
    if (typeof server._pipelineRelayStop === 'function') {
        await server._pipelineRelayStop();
        server._pipelineRelayStop = null;
    }
});

// Registered last = runs first: stop consuming pipeline events immediately.
shutdownManager.register('pipeline-event-bus-subscriber', async () => {
    if (server._pipelineEventBusSubscriber) {
        await server._pipelineEventBusSubscriber.stop();
        server._pipelineEventBusSubscriber = null;
    }
});

// Wire OS signals — process.once to avoid re-entrancy.
process.once('SIGTERM', () => shutdownManager.trigger('SIGTERM'));
process.once('SIGINT',  () => shutdownManager.trigger('SIGINT'));
process.once('SIGUSR2', () => shutdownManager.trigger('SIGUSR2')); // Nodemon restart

// NFR #76: a failed request to a remote dependency (DynamoDB, Redis, the
// platform) that nobody awaited is logged and the process keeps serving its
// sockets; anything else is treated as a bug and shuts down as before.
const processErrorGuard = createProcessErrorGuard({
    logger: structuredLogger,
    onFatal: (kind, err) => {
        structuredLogger.error({ err }, kind === 'uncaughtException' ? 'Uncaught Exception' : 'Unhandled Rejection');
        shutdownManager.trigger(kind);
    },
});
process.on('uncaughtException', (error) => { processErrorGuard.handle('uncaughtException', error); });
process.on('unhandledRejection', (reason) => { processErrorGuard.handle('unhandledRejection', reason); });

server.start().catch((error) => {
    structuredLogger.error({ err: error }, 'Failed to start server');
    process.exit(1);
});
