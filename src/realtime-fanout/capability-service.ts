// src/realtime-fanout/capability-service.ts
//
// Live-update push wiring for the capability + feature-flag client surfaces.
//
// realtime-modules' `useCapability` / `useFeatureFlag` hooks fetch an initial
// value over REST (GET /api/capabilities, GET /api/feature-flags/:name) and
// then listen for server-pushed frames so state stays fresh without a remount:
//
//   { type: 'capability:updated',  payload: { name, enabled, channel?, version?, metadata? } }
//   { type: 'feature-flag:updated', payload: { name, enabled, variant?, metadata? } }
//
// This service is the bridge that emits those frames:
//
//   1. Feature flags — subscribes to the store's change-listener (when the
//      store is observable) and broadcasts `feature-flag:updated` to ALL
//      connected clients on every set/delete.
//   2. Capabilities — exposes `emitCapabilityChange(...)`, invoked by the
//      control-plane subscriber whenever a CRD registers/updates a channel
//      capability, and broadcasts `capability:updated` to all clients.
//
// Broadcast goes through MessageRouter.broadcastToAll(frame), which delivers
// to every local WS client AND fans the frame out to peer nodes over Redis —
// so a flag flip on one node reaches clients connected to any node.

import type {
    FeatureFlagEvaluation,
    FeatureFlagChange,
    ObservableFeatureFlagStore,
    FeatureFlagStore,
} from '../feature-flags/types';

/** Minimal broadcast surface — MessageRouter.broadcastToAll. */
export interface BroadcastSink {
    broadcastToAll(message: unknown, excludeClientId?: string | null): Promise<void> | void;
}

export interface CapabilityServiceLogger {
    debug?: (...args: any[]) => void;
    info?: (...args: any[]) => void;
    warn?: (...args: any[]) => void;
    error?: (...args: any[]) => void;
}

export interface CapabilityServiceOptions {
    /** Broadcast sink — the gateway's MessageRouter. */
    messageRouter: BroadcastSink;
    /** Feature-flag store. Live pushes require it to be observable (subscribe()). */
    featureFlags?: FeatureFlagStore | null;
    logger?: CapabilityServiceLogger;
}

/** Frame payload for a `capability:updated` push. */
export interface CapabilityUpdatedPayload {
    name: string;
    enabled: boolean;
    channel?: string;
    version?: string;
    metadata?: Record<string, unknown>;
}

/** Frame payload for a `feature-flag:updated` push. */
export interface FeatureFlagUpdatedPayload {
    name: string;
    enabled: boolean;
    variant?: string;
    metadata?: Record<string, unknown>;
}

function isObservableStore(
    store: FeatureFlagStore | null | undefined,
): store is ObservableFeatureFlagStore {
    return !!store && typeof (store as ObservableFeatureFlagStore).subscribe === 'function';
}

/**
 * Build the wire frame for a feature-flag change. A deleted flag
 * (`evaluation === null`) is broadcast as `{ enabled: false }` so subscribed
 * clients fall back to the disabled state rather than going stale.
 */
export function buildFeatureFlagFrame(change: FeatureFlagChange): {
    type: 'feature-flag:updated';
    payload: FeatureFlagUpdatedPayload;
} {
    const evaluation: FeatureFlagEvaluation | null = change.evaluation;
    const payload: FeatureFlagUpdatedPayload = {
        name: change.name,
        enabled: evaluation?.enabled ?? false,
    };
    if (evaluation?.variant !== undefined) payload.variant = evaluation.variant;
    if (evaluation?.metadata !== undefined) payload.metadata = evaluation.metadata;
    return { type: 'feature-flag:updated', payload };
}

/** Build the wire frame for a capability change. */
export function buildCapabilityFrame(payload: CapabilityUpdatedPayload): {
    type: 'capability:updated';
    payload: CapabilityUpdatedPayload;
} {
    return { type: 'capability:updated', payload };
}

/**
 * CapabilityService — owns the broadcast wiring for capability + feature-flag
 * live updates. Instantiate once in server.ts after the MessageRouter and
 * feature-flag store are ready, call `start()`, and hand `emitCapabilityChange`
 * to the control-plane subscriber.
 */
export class CapabilityService {
    private readonly router: BroadcastSink;
    private readonly featureFlags: FeatureFlagStore | null;
    private readonly logger: CapabilityServiceLogger;
    private unsubscribeFlags: (() => void) | null = null;

    constructor(opts: CapabilityServiceOptions) {
        this.router = opts.messageRouter;
        this.featureFlags = opts.featureFlags ?? null;
        this.logger = opts.logger ?? {};
    }

    /**
     * Subscribe to the feature-flag store so every set/delete broadcasts a
     * `feature-flag:updated` frame. Idempotent. No-op when the store is not
     * observable (remote/poll-based stores) — those push via their own path.
     */
    start(): void {
        if (this.unsubscribeFlags) return; // already started
        if (!isObservableStore(this.featureFlags)) {
            this.logger.debug?.('[capability-service] feature-flag store is not observable — no live flag pushes');
            return;
        }
        this.unsubscribeFlags = this.featureFlags.subscribe((change) => {
            void this.broadcastFeatureFlagChange(change);
        });
        this.logger.info?.('[capability-service] subscribed to feature-flag store for live pushes');
    }

    /** Tear down the flag subscription. Safe to call when not started. */
    stop(): void {
        if (this.unsubscribeFlags) {
            try {
                this.unsubscribeFlags();
            } catch {
                /* listener teardown is best-effort */
            }
            this.unsubscribeFlags = null;
        }
    }

    /** Broadcast a `feature-flag:updated` frame to all clients. */
    private async broadcastFeatureFlagChange(change: FeatureFlagChange): Promise<void> {
        const frame = buildFeatureFlagFrame(change);
        try {
            await this.router.broadcastToAll(frame);
            this.logger.debug?.('[capability-service] broadcast feature-flag:updated', {
                name: frame.payload.name,
                enabled: frame.payload.enabled,
            });
        } catch (err: any) {
            this.logger.warn?.('[capability-service] feature-flag broadcast failed', {
                name: change.name,
                error: err && err.message,
            });
        }
    }

    /**
     * Broadcast a `capability:updated` frame to all clients. Called by the
     * control-plane subscriber whenever a CRD registers/updates a channel
     * capability. Best-effort — a broadcast failure is logged, not thrown,
     * so the control-plane apply path is never disrupted.
     */
    async emitCapabilityChange(payload: CapabilityUpdatedPayload): Promise<void> {
        const frame = buildCapabilityFrame(payload);
        try {
            await this.router.broadcastToAll(frame);
            this.logger.debug?.('[capability-service] broadcast capability:updated', {
                name: payload.name,
                channel: payload.channel,
                enabled: payload.enabled,
            });
        } catch (err: any) {
            this.logger.warn?.('[capability-service] capability broadcast failed', {
                name: payload.name,
                error: err && err.message,
            });
        }
    }
}
