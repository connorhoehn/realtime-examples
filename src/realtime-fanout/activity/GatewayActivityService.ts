// src/realtime-fanout/activity/GatewayActivityService.ts
//
// Gateway-side thin wrapper around the in-tree ActivityService
// (src/realtime-fanout/activity/ActivityService.ts). The base service
// owns the WS surface (subscribe / unsubscribe / publish / getHistory /
// disconnect / auto-subscribe) — this wrapper adds two gateway-owned concerns:
//
//   1. Event-catalog durable publish for `activity.recorded` with bounded
//      retries + exponential backoff + a Prometheus counter for
//      final-failure visibility. The catalog client + retry tunables are
//      gateway-owned, so they live here rather than in the base service.
//
//   2. The `setEventCatalog` setter the gateway server.ts calls once the
//      event-catalog finishes startup. Library doesn't expose this.
//
// Implementation note — the durable copy is triggered by intercepting
// the library's call to `historyStore.append(BROADCAST_CHANNEL,
// enrichedPayload)`. The library makes exactly one such call per
// `handlePublish` with the byte-identical enriched payload it broadcasts.
// Wrapping the store guarantees the durable copy and the live broadcast
// carry the same timestamp + userId + displayName — no separate
// re-enrichment, no drift.
//
// Type-import note: subpath imports (e.g. event-catalog/dlq) use runtime
// `require()` + structural types declared locally because ts-jest's
// tsconfig uses `moduleResolution: 'node'` which doesn't honour
// package.json `exports` for subpaths.

import { retryWithBackoff } from 'distributed-core';
import { createValidatingPublisher } from '@connorhoehn/event-catalog';
// Subpath import uses require-cast with a structural type because tsconfig uses
// moduleResolution: 'node' which does not honour package.json `exports` maps.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { DLQManager, InMemoryDLQStore } = require('@connorhoehn/event-catalog/dlq') as {
    DLQManager: new (store: { append(record: any): Promise<void>; list(opts?: any): Promise<any[]>; delete(id: string): Promise<void>; clear(eventName?: string): Promise<void>; }) => {
        append(eventName: string, payload: unknown, reason: string, errorMessage?: string): Promise<void>;
        list(opts?: any): Promise<Array<{ id: string; eventName: string; payload: unknown; reason: string; errorMessage?: string; enqueuedAt: string; retryCount: number }>>;
    };
    InMemoryDLQStore: new (maxEntries?: number) => { append(record: any): Promise<void>; list(opts?: any): Promise<any[]>; delete(id: string): Promise<void>; clear(eventName?: string): Promise<void>; };
};
import {
    ACTIVITY_PUBLISH_MAX_ATTEMPTS,
    ACTIVITY_PUBLISH_BACKOFF_BASE_MS,
} from '../../config/constants';
import { recordActivityPublishFailure } from '../../observability/metrics';
import type {
    ActivityEvent,
    ActivityHistoryStoreContract,
} from './adapters/RedisActivityHistoryStore';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { ActivityService: LibActivityService } = require('@connorhoehn/realtime-modules/activity') as {
    ActivityService: new (opts: GatewayActivityServiceOpts) => any;
};

interface EventCatalogLike {
    publish(name: string, payload: any): Promise<unknown>;
    /** Optional — present on the full EventCatalog instance (EC v0.3.32+). */
    getRegistry?(): import('@connorhoehn/event-catalog').Registry;
}

interface ActivityLibLogger {
    debug(...args: any[]): void;
    info(...args: any[]): void;
    warn(...args: any[]): void;
    error(...args: any[]): void;
}

interface ActivityLibRouter {
    sendToClient(clientId: string, message: any): void;
    sendToChannel?(channel: string, message: any): Promise<void> | void;
    subscribeToChannel?(clientId: string, channel: string): Promise<void> | void;
    unsubscribeFromChannel?(clientId: string, channel: string): Promise<void> | void;
    getClientData?(clientId: string): any;
}

interface GatewayActivityServiceOpts {
    messageRouter: ActivityLibRouter | null;
    logger: ActivityLibLogger;
    metricsCollector?: any;
    historyStore?: ActivityHistoryStoreContract;
    config?: {
        maxHistoryItems?: number;
        maxChannelIdLength?: number;
        /** Library default false (>= 0.107); the gateway publishes through guardActivityService instead. */
        allowClientPublish?: boolean;
        /** Library default false (>= 0.107); the gateway subscribes each socket to its tenant feed instead. */
        autoSubscribeBroadcast?: boolean;
    };
}

/**
 * History-store wrapper that intercepts every `append` to forward the
 * payload to the gateway-owned event-catalog durable-publish path, then
 * delegates the actual persistence to the wrapped store (the gateway's
 * RedisActivityHistoryStore in production). Returns a tuple of the
 * wrapped store plus a setter the outer GatewayActivityService uses to
 * inject the catalog handle after construction (server.ts wires the
 * catalog asynchronously, after services are initialised).
 */
function wrapHistoryStoreWithCatalog(
    inner: ActivityHistoryStoreContract,
    getLogger: () => ActivityLibLogger,
    dlqManager: InstanceType<typeof DLQManager>,
): { store: ActivityHistoryStoreContract; setCatalog: (c: EventCatalogLike | null) => void } {
    let catalog: EventCatalogLike | null = null;
    const store: ActivityHistoryStoreContract = {
        async append(channelId: string, event: ActivityEvent): Promise<void> {
            // Fire the durable-publish first (fire-and-forget, never
            // blocks the live broadcast / WS ack). The library's
            // handlePublish already wraps its `historyStore.append`
            // call in `.catch` so we don't need to swallow rejections
            // here on its behalf — but we DO need to make sure our own
            // retry/backoff promise doesn't bubble. The logger is read
            // lazily each call so callers can reassign `svc.logger`
            // after construction (preserves the in-tree behaviour the
            // pre-lift activity-service tests relied on).
            if (catalog && typeof catalog.publish === 'function') {
                publishToCatalogWithRetry(catalog, event, getLogger(), dlqManager).catch(() => { /* swallowed */ });
            }
            await inner.append(channelId, event);
        },
        async list(channelId: string, limit: number): Promise<ActivityEvent[]> {
            return inner.list(channelId, limit);
        },
    };
    return {
        store,
        setCatalog: (c: EventCatalogLike | null) => { catalog = c; },
    };
}

/**
 * Publish `activity.recorded` to the event-catalog with bounded
 * retries. Mirrors the predecessor's
 * `_publishActivityToCatalogWithRetry` semantics verbatim:
 *
 *   - up to ACTIVITY_PUBLISH_MAX_ATTEMPTS tries
 *   - exponential backoff: ACTIVITY_PUBLISH_BACKOFF_BASE_MS *
 *     2^(attempt-1) ms between attempts
 *   - transient failures log a warn; the final-failure path logs an
 *     error + increments `activity_publish_failures_total`
 *   - never throws
 */
async function publishToCatalogWithRetry(
    catalog: EventCatalogLike,
    enrichedPayload: ActivityEvent,
    logger: ActivityLibLogger,
    dlqManager?: InstanceType<typeof DLQManager>,
): Promise<void> {
    // Wrap the raw publish with schema validation in warn mode so payload
    // shape violations are surfaced as warnings without blocking delivery.
    // Falls back to the unwrapped publish when getRegistry() is unavailable
    // (e.g. in tests that supply a stub catalog without a registry).
    const rawPublishFn = (payload: ActivityEvent) =>
        catalog.publish('activity.recorded', payload) as Promise<void>;
    const validatedPublish = (typeof catalog.getRegistry === 'function')
        ? createValidatingPublisher(
            catalog.getRegistry(),
            'activity.recorded',
            rawPublishFn,
            {
                mode: 'warn',
                onValidationError: (eventName: string, errors: string[], payload: unknown) => {
                    if (dlqManager) {
                        void dlqManager.append(eventName, payload, 'VALIDATION_FAILED', errors.join('; '));
                    }
                },
            },
          )
        : rawPublishFn;

    try {
        await retryWithBackoff(
            () => validatedPublish(enrichedPayload),
            {
                maxAttempts: ACTIVITY_PUBLISH_MAX_ATTEMPTS,
                initialDelayMs: ACTIVITY_PUBLISH_BACKOFF_BASE_MS,
                multiplier: 2,
                maxDelayMs: Number.MAX_SAFE_INTEGER,
                onRetry: (err, attempt) => {
                    logger.warn('[activity] event-catalog publish failed; retrying', {
                        eventType: enrichedPayload.eventType,
                        attempt,
                        maxAttempts: ACTIVITY_PUBLISH_MAX_ATTEMPTS,
                        error: (err as any) && (err as any).message,
                    });
                },
            },
        );
    } catch (err: any) {
        try { recordActivityPublishFailure(); } catch (_) { /* metrics best-effort */ }
        logger.error('[activity] event-catalog publish failed after retries; durable copy dropped', {
            eventType: enrichedPayload.eventType,
            attempts: ACTIVITY_PUBLISH_MAX_ATTEMPTS,
            err,
        });
    }
}

/**
 * Gateway-side ActivityService. Identical wire surface to the lifted
 * library, but with the event-catalog `activity.recorded` publish-with-
 * retry path layered back in via a history-store wrapper. Constructed
 * by server.ts with the Redis-backed history store and wired with the
 * EventCatalog handle once the catalog finishes startup.
 */
export class GatewayActivityService extends LibActivityService {
    private readonly _setCatalog: (c: EventCatalogLike | null) => void;
    private readonly dlqManager: InstanceType<typeof DLQManager>;

    constructor(opts: GatewayActivityServiceOpts) {
        // Wrap the caller-supplied history store BEFORE handing it to
        // the library. The library reads `opts.historyStore` once at
        // construction; wrapping post-hoc would not work.
        const inner = opts.historyStore;
        if (!inner) {
            // Should not happen in production wiring — gateway always
            // supplies the Redis adapter. If it does happen, fall back
            // to the library's default and forgo the durable path
            // entirely (better than throwing at startup).
            super(opts);
            this._setCatalog = () => { /* no historyStore wired — no-op */ };
            this.dlqManager = new DLQManager(new InMemoryDLQStore(200));
            return;
        }
        // We need `this.logger` (which the lib sets in its ctor) to be
        // the source of truth so reassignment after construction
        // (`svc.logger = ...`) propagates to the durable-publish path.
        // But we can't reference `this` before `super(...)`, so we
        // declare a tmp ref the closure can read AFTER super() runs.
        const self: { logger?: ActivityLibLogger } = {};
        const dlqManager = new DLQManager(new InMemoryDLQStore(200)); // 200-entry ring
        const { store, setCatalog } = wrapHistoryStoreWithCatalog(
            inner,
            () => (self.logger ?? opts.logger),
            dlqManager,
        );
        super({ ...opts, historyStore: store });
        self.logger = (this as any).logger;
        // Trap future writes to `.logger` so the getter returns the
        // current assignment. Object.defineProperty preserves enumerable
        // semantics so library introspection (Object.keys, etc.) stays
        // unchanged.
        Object.defineProperty(this, 'logger', {
            configurable: true,
            enumerable: true,
            get(): ActivityLibLogger { return self.logger as ActivityLibLogger; },
            set(value: ActivityLibLogger) { self.logger = value; },
        });
        this._setCatalog = setCatalog;
        this.dlqManager = dlqManager;
    }

    /**
     * Inject the event-catalog instance once the server has stood it up.
     * Until set, the durable activity publish is a no-op — events still
     * broadcast live to subscribers, but no durable copy is recorded.
     * In production the catalog should always be wired.
     */
    setEventCatalog(catalog: EventCatalogLike | null): void {
        this._setCatalog(catalog);
    }

    /**
     * Expose the in-memory DLQ ring for operator inspection. The DLQ
     * captures schema-validation failures from the `createValidatingPublisher`
     * call (mode: 'warn') so payload shape violations are visible without
     * blocking delivery. The store holds at most 200 entries (oldest evicted
     * when full) and is reset on process restart. Use GET /api/activity/dlq
     * to read entries over HTTP.
     */
    getDlqManager(): InstanceType<typeof DLQManager> {
        return this.dlqManager;
    }
}

export default GatewayActivityService;
