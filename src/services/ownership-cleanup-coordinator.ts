// services/ownership-cleanup-coordinator.ts
/**
 * OwnershipCleanupCoordinator
 *
 * Subscribes to the room-ownership-service's `ownership:gained` and
 * `ownership:lost` events and dispatches to per-resource-type cleanup
 * handlers. Used to flush/discard local resource state when this node
 * loses ownership of a room, and to hydrate state when it gains
 * ownership.
 *
 * Wave 4b W1 task: this is a thin coordinator. Per-resource-type cleanup
 * handler logic is stubbed out here as no-op placeholders that log what
 * they would do — Wave 4c will replace these stubs with real
 * implementations against the chat / presence / reactions / cursors
 * services.
 *
 * Note: `crdt-editor` is intentionally NOT registered here. The CRDT
 * editor partition-merge story is separately planned (see the
 * distributed-core integration spec); this coordinator must not dispatch
 * to a `crdt-editor` resource type.
 */

import { EventEmitter } from 'events';
import Logger from '../utils/logger';
import { recordCoordDispatchSkipped } from '../observability/metrics';

interface CleanupHandler {
  onLost?: ((roomId: string, payload: any) => Promise<void>) | null;
  onGained?: ((roomId: string, payload: any) => Promise<void>) | null;
}

/**
 * Default idempotency dedup window. The audit (#21) flagged that handlers
 * have no idempotency check — duplicate `ownership:lost`/`gained` events for
 * the same roomId would re-run unbounded cleanup work (e.g. cursor flushes).
 * Within this window, repeat dispatches for the same (kind, roomId) are
 * skipped and counted via the `coord_dispatch_skipped_total` metric.
 *
 * Set DEFAULT_IDEMPOTENCY_WINDOW_MS to 0 (or pass `idempotencyWindowMs: 0`)
 * to disable the guard entirely — preserves the prior behavior.
 */
const DEFAULT_IDEMPOTENCY_WINDOW_MS = 5000;

/**
 * Cap on the in-memory dedup-key tracker. The audit explicitly called out
 * "handlers can do unbounded work" — we also cap the dedup map so it can
 * never itself become an unbounded leak. On overflow, oldest entries are
 * evicted (FIFO via Map iteration order).
 */
const MAX_DEDUP_ENTRIES = 10_000;

class OwnershipCleanupCoordinator {
    ownershipService: any;
    logger: any;
    _handlers: Map<string, CleanupHandler>;
    _started: boolean;
    _onLostListener: ((payload: any) => void) | null;
    _onGainedListener: ((payload: any) => void) | null;
    _idempotencyWindowMs: number;
    _maxDedupEntries: number;
    _recentDispatches: Map<string, number>;
    _now: () => number;

    /**
     * @param {object} deps
     * @param {object} deps.ownershipService - room-ownership-service singleton (EventEmitter-like)
     * @param {object} deps.logger - logger with .info/.warn/.error
     * @param {number} [deps.idempotencyWindowMs] - dedup window for repeat
     *     (kind, roomId) dispatches. Defaults to DEFAULT_IDEMPOTENCY_WINDOW_MS.
     *     Set to 0 to disable.
     * @param {number} [deps.maxDedupEntries] - cap on the in-memory dedup-key
     *     tracker. Defaults to MAX_DEDUP_ENTRIES (10_000). Test-only knob so
     *     the FIFO-eviction boundary at the cap can be exercised deterministically
     *     without driving production-sized loops.
     * @param {() => number} [deps.now] - clock override for tests
     */
    constructor({
        ownershipService,
        logger,
        idempotencyWindowMs,
        maxDedupEntries,
        now,
    }: {
        ownershipService?: any;
        logger?: any;
        idempotencyWindowMs?: number;
        maxDedupEntries?: number;
        now?: () => number;
    } = {}) {
        if (!ownershipService) {
            throw new Error('OwnershipCleanupCoordinator: ownershipService is required');
        }
        this.ownershipService = ownershipService;
        this.logger = logger || new (Logger as any)('ownership-cleanup-coordinator');

        this._handlers = new Map();

        this._started = false;
        this._onLostListener = null;
        this._onGainedListener = null;

        this._idempotencyWindowMs =
            typeof idempotencyWindowMs === 'number' && idempotencyWindowMs >= 0
                ? idempotencyWindowMs
                : DEFAULT_IDEMPOTENCY_WINDOW_MS;
        this._maxDedupEntries =
            typeof maxDedupEntries === 'number' && maxDedupEntries > 0
                ? maxDedupEntries
                : MAX_DEDUP_ENTRIES;
        this._recentDispatches = new Map();
        this._now = typeof now === 'function' ? now : () => Date.now();
    }

    /**
     * Register cleanup handlers for a resource type.
     * @param {string} resourceType - 'chat' | 'presence' | 'reactions' | 'cursors'
     * @param {CleanupHandler} handlers
     */
    registerCleanupHandler(resourceType: string, handlers: CleanupHandler): void {
        if (typeof resourceType !== 'string' || resourceType.length === 0) {
            throw new Error('registerCleanupHandler: resourceType must be a non-empty string');
        }
        if (resourceType === 'crdt-editor') {
            // Hard guard: spec says crdt-editor is intentionally excluded.
            throw new Error(
                'registerCleanupHandler: crdt-editor is intentionally excluded from coordinator dispatch'
            );
        }
        if (!handlers || typeof handlers !== 'object') {
            throw new Error('registerCleanupHandler: handlers must be an object');
        }
        this._handlers.set(resourceType, {
            onLost: typeof handlers.onLost === 'function' ? handlers.onLost : null,
            onGained: typeof handlers.onGained === 'function' ? handlers.onGained : null,
        });
    }

    /**
     * @returns {string[]} list of registered resource type names
     */
    getRegisteredTypes(): string[] {
        return Array.from(this._handlers.keys());
    }

    /**
     * Subscribe to ownership service events.
     * If the ownership service does not implement `.on()` (e.g. the feature
     * flag is off and the singleton is a no-op stub), this is a quiet
     * no-op — callers should be safe to invoke regardless of config.
     */
    start(): void {
        if (this._started) return;

        if (!this.ownershipService || typeof this.ownershipService.on !== 'function') {
            this.logger.info(
                'ownership-cleanup-coordinator: ownership service does not expose .on(); start() is a no-op (feature flag likely disabled)'
            );
            return;
        }

        this._onLostListener = (payload: any) => this._dispatch('onLost', payload);
        this._onGainedListener = (payload: any) => this._dispatch('onGained', payload);

        try {
            this.ownershipService.on('ownership:lost', this._onLostListener);
            this.ownershipService.on('ownership:gained', this._onGainedListener);
            this._started = true;
            this.logger.info('ownership-cleanup-coordinator: started', {
                registeredTypes: this.getRegisteredTypes(),
            });
        } catch (err: any) {
            this.logger.warn('ownership-cleanup-coordinator: failed to subscribe to ownership events', { err });
            this._onLostListener = null;
            this._onGainedListener = null;
        }
    }

    /**
     * Unsubscribe from ownership service events.
     */
    stop(): void {
        if (!this._started) return;

        if (this.ownershipService && typeof this.ownershipService.off === 'function') {
            try {
                if (this._onLostListener) {
                    this.ownershipService.off('ownership:lost', this._onLostListener);
                }
                if (this._onGainedListener) {
                    this.ownershipService.off('ownership:gained', this._onGainedListener);
                }
            } catch (err: any) {
                this.logger.warn('ownership-cleanup-coordinator: failed to unsubscribe', { err });
            }
        } else if (this.ownershipService && typeof this.ownershipService.removeListener === 'function') {
            try {
                if (this._onLostListener) {
                    this.ownershipService.removeListener('ownership:lost', this._onLostListener);
                }
                if (this._onGainedListener) {
                    this.ownershipService.removeListener('ownership:gained', this._onGainedListener);
                }
            } catch (err: any) {
                this.logger.warn('ownership-cleanup-coordinator: failed to unsubscribe', { err });
            }
        }

        this._onLostListener = null;
        this._onGainedListener = null;
        this._started = false;
        this._recentDispatches.clear();
        this.logger.info('ownership-cleanup-coordinator: stopped');
    }

    /**
     * F21 — swap in the REAL room-ownership-service singleton once it
     * resolves, replacing the synchronous EventEmitter placeholder that
     * {@link getOwnershipCleanupCoordinator}'s lazy default path hands out
     * (see that function's docs). No-op if `realService` is falsy or is
     * already the current one. If already `start()`ed (against the
     * placeholder, or a prior service), re-subscribes against the new
     * service so no caller ever needs to know this happened.
     */
    _rewireOwnershipService(realService: any): void {
        if (!realService || realService === this.ownershipService) return;
        const wasStarted = this._started;
        if (wasStarted) this.stop();
        this.ownershipService = realService;
        if (wasStarted) this.start();
    }

    /**
     * Dispatch an ownership event to all registered handlers in parallel.
     *
     * Dispatch model: every registered resource-type handler is invoked
     * for every event. Ownership events from the room-ownership-service
     * are room-scoped, not resource-type-scoped — when this node loses
     * ownership of `roomId`, ALL local resource types associated with that
     * room must be flushed (chat buffer, presence, reactions, cursors).
     * Conversely on `ownership:gained`, each resource type independently
     * decides whether/how to hydrate.
     *
     * Each handler call is wrapped via Promise.allSettled so one
     * resource-type's failure cannot block the others. Fire-and-forget.
     *
     * @param {'onLost' | 'onGained'} kind
     * @param {object} payload event payload from ownership-service; expected to include roomId
     */
    _dispatch(kind: 'onLost' | 'onGained', payload: any): void {
        const roomId = payload && (payload.roomId || payload.resourceId);
        if (!roomId) {
            this.logger.warn('ownership-cleanup-coordinator: event missing roomId', { kind, payload });
            return;
        }

        // Idempotency guard (audit #21). Ownership transitions can fire
        // duplicate events for the same room — e.g. the singleton lazy-bootstrap
        // race (audit #20), pub/sub redeliveries on the underlying ownership
        // service, or rapid lose→gain→lose flapping during a node restart.
        // Without this guard, every duplicate would re-invoke unbounded handler
        // work (CursorService.cleanupRoom, ChatService cache flushes, etc.).
        if (this._idempotencyWindowMs > 0) {
            const dedupKey = `${kind}|${roomId}`;
            const now = this._now();
            const last = this._recentDispatches.get(dedupKey);
            if (typeof last === 'number' && now - last < this._idempotencyWindowMs) {
                this.logger.debug(
                    'ownership-cleanup-coordinator: skipping duplicate dispatch',
                    { kind, roomId, ageMs: now - last, windowMs: this._idempotencyWindowMs },
                );
                // Metric kind drops the `on` prefix: 'onLost' → 'lost',
                // 'onGained' → 'gained'. The recorder allow-lists values so
                // an unexpected kind silently no-ops instead of unbounded
                // cardinality.
                try {
                    recordCoordDispatchSkipped(
                        kind === 'onLost' ? 'lost' : kind === 'onGained' ? 'gained' : kind,
                        'duplicate',
                    );
                } catch (_e) { /* metrics must never block dispatch */ }
                return;
            }
            // Record + opportunistic GC. Remove-then-set ensures Map iteration
            // order = recency (oldest first), so FIFO eviction is correct.
            if (typeof last === 'number') this._recentDispatches.delete(dedupKey);
            this._recentDispatches.set(dedupKey, now);
            if (this._recentDispatches.size > this._maxDedupEntries) {
                // Evict the oldest ~10% to amortize the trim cost.
                const trimTarget = Math.floor(this._maxDedupEntries * 0.9);
                while (this._recentDispatches.size > trimTarget) {
                    const oldestKey = this._recentDispatches.keys().next().value;
                    if (oldestKey === undefined) break;
                    this._recentDispatches.delete(oldestKey);
                }
            }
        }

        const tasks: Promise<void>[] = [];
        for (const [resourceType, handlers] of this._handlers.entries()) {
            const fn = handlers && handlers[kind];
            if (typeof fn !== 'function') continue;
            tasks.push(
                (async () => {
                    try {
                        await fn(roomId, payload);
                    } catch (err: any) {
                        // Swallow + log: one handler must not block others.
                        this.logger.error(
                            `ownership-cleanup-coordinator: ${resourceType} ${kind} handler threw`,
                            { roomId, err }
                        );
                    }
                })()
            );
        }

        // Fire-and-forget; allSettled so we never reject upstream.
        Promise.allSettled(tasks).then((results) => {
            const failures = results.filter((r) => r.status === 'rejected');
            if (failures.length > 0) {
                // Should be unreachable because each task swallows its own
                // errors, but guard anyway.
                this.logger.warn('ownership-cleanup-coordinator: dispatch had unexpected rejections', {
                    kind,
                    roomId,
                    failures: failures.length,
                });
            }
        });
    }
}

// ---------------------------------------------------------------------------
// Singleton accessor
// ---------------------------------------------------------------------------

let _singleton: OwnershipCleanupCoordinator | null = null;

/**
 * Lazily instantiate the coordinator against the room-ownership-service
 * singleton, register the stub handlers, and return it. Subsequent calls
 * return the same instance.
 *
 * @param {object} [opts]
 * @param {object} [opts.ownershipService] - override (mainly for tests)
 * @param {object} [opts.logger] - override logger
 * @returns {OwnershipCleanupCoordinator}
 */
function getOwnershipCleanupCoordinator(opts: { ownershipService?: any; logger?: any } = {}): OwnershipCleanupCoordinator {
    if (_singleton) return _singleton;

    const logger = opts.logger || new (Logger as any)('ownership-cleanup-coordinator');
    let ownershipService = opts.ownershipService;
    let deferredRealService: Promise<any> | null = null;
    if (!ownershipService) {
        // Lazy require so this module loads even if room-ownership-service
        // hasn't been written yet (Wave 4b W1 is parallel to this task).
        // eslint-disable-next-line global-require
        const mod = require('./room-ownership-service');
        if (typeof mod.getRoomOwnershipService === 'function') {
            // F21: getRoomOwnershipService() is ASYNC (it bootstraps the
            // cluster on first call, or polls an in-flight bootstrap — see
            // room-ownership-service.ts). The prior code assigned its return
            // value directly as `ownershipService`, i.e. handed the
            // coordinator a raw, un-awaited Promise. A Promise has no
            // `.on()`, so start() always fell into the "ownership service
            // does not expose .on()" branch and logged the misleading
            // "feature flag likely disabled" message — even when the flag
            // was ON and a real service was one microtask away.
            //
            // Callers register cleanup handlers synchronously at
            // service-init time (chat/cursor/reaction-service construction),
            // well before the cluster bootstrap can possibly resolve, so
            // this function must keep returning an immediately-usable
            // coordinator. Hand it a real (but inert) EventEmitter as a
            // placeholder ownershipService — start()/stop() work against it
            // right away — and swap in the REAL resolved service via
            // `_rewireOwnershipService()` once the promise settles, from
            // wherever this file's caller is.
            ownershipService = new EventEmitter();
            deferredRealService = mod.getRoomOwnershipService();
        } else if (mod && typeof mod.on === 'function') {
            ownershipService = mod;
        } else {
            ownershipService = mod;
        }
    }

    const coord = new OwnershipCleanupCoordinator({ ownershipService, logger });

    registerStubHandlers(coord, logger);
    _singleton = coord;

    if (deferredRealService) {
        deferredRealService
            .then((real: any) => coord._rewireOwnershipService(real))
            .catch((err: any) => {
                logger.warn('ownership-cleanup-coordinator: failed to resolve room-ownership-service', { err });
            });
    }

    return _singleton;
}

/**
 * Reset the singleton — testing only.
 * @private
 */
function _resetSingletonForTests(): void {
    _singleton = null;
}

/**
 * Pre-register Wave-4c stub handlers. Each handler is a no-op that logs
 * what it _would_ do; Wave 4c replaces these with real flush/hydrate
 * implementations.
 *
 * NOTE: `crdt-editor` is intentionally NOT registered. CRDT-editor
 * partition-merge is a separate story.
 *
 * @param {OwnershipCleanupCoordinator} coord
 * @param {object} log
 */
function registerStubHandlers(coord: OwnershipCleanupCoordinator, log: any): void {
    coord.registerCleanupHandler('chat', {
        onLost: async (roomId: string) => {
            log.info('would discard chat buffer for roomId', { roomId, resourceType: 'chat' });
        },
        onGained: async (roomId: string) => {
            log.info('would hydrate chat for roomId', { roomId, resourceType: 'chat' });
        },
    });

    coord.registerCleanupHandler('presence', {
        onLost: async (roomId: string) => {
            log.info('would flush presence for roomId', { roomId, resourceType: 'presence' });
        },
        onGained: async (roomId: string) => {
            log.info('would hydrate presence for roomId', { roomId, resourceType: 'presence' });
        },
    });

    coord.registerCleanupHandler('reactions', {
        onLost: async (roomId: string) => {
            log.info('would discard reactions for roomId', { roomId, resourceType: 'reactions' });
        },
        onGained: async (roomId: string) => {
            log.info('no-op (reactions don\'t hydrate) for roomId', {
                roomId,
                resourceType: 'reactions',
            });
        },
    });

    coord.registerCleanupHandler('cursors', {
        onLost: async (roomId: string) => {
            log.info('would discard cursors for roomId', { roomId, resourceType: 'cursors' });
        },
        onGained: async (roomId: string) => {
            log.info('no-op (cursors don\'t hydrate) for roomId', {
                roomId,
                resourceType: 'cursors',
            });
        },
    });
}

export {
    OwnershipCleanupCoordinator,
    getOwnershipCleanupCoordinator,
    _resetSingletonForTests,
};
