// core/owner-send-handoff.ts
//
// B2 (WAVE-PLAN-2026-06-10): flag-gated adoption of distributed-core's
// HintedHandoffQueue for owner-routed peer-send failures.
//
// Today, when MessageRouter.sendToChannel resolves a non-local room owner
// and `PeerMessaging.sendToPeer` fails, the frame immediately degrades to
// full-cluster Redis broadcast — a network blip to ONE peer amplifies
// into fan-out to EVERY node. This wrapper turns that first response into
// queue-and-replay: failed frames land in a bounded per-peer FIFO and are
// replayed in order once the peer is reachable again. Broadcast remains
// the worst case (overflow, entry-age expiry, ownership moved), never a
// silent drop.
//
// Recovery trigger — periodic replay probe (default 1s via
// HINTED_HANDOFF_RETRY_INTERVAL_MS, override WSG_HINTED_HANDOFF_RETRY_MS):
// each tick attempts to drain every peer with queued frames; the first
// successful `replaySend` IS the recovery signal, and the drain continues
// in order from there. Chosen over the alternatives deliberately:
//   - DC FailureDetector 'node-recovered' only fires after the peer was
//     marked non-ALIVE. A transport blip that fails a send while gossip
//     still says ALIVE would never fire it, stranding frames until expiry.
//     Its availability also differs between the N=1 Cluster-facade and
//     N>1 createCluster bootstrap paths.
//   - RedisPeerRegister heartbeats are poll-only (no events) and measure
//     registration liveness, not transport reachability.
// The probe directly measures the thing that failed — the send path —
// and with a 10s default entry TTL a 1s tick bounds added latency. Cost
// when idle: zero sends (the tick is a no-op unless a queue is non-empty).
//
// Ordering: frames replay FIFO per peer. While a peer has queued frames,
// the router enqueues NEW frames for that peer behind them instead of
// attempting a direct send, so a recovered link can't let frame N+1
// overtake frame N. Overflow/expiry flush from the HEAD of the queue
// (oldest first), so flush-to-broadcast also preserves relative order.
//
// Ownership churn: before each replay the CURRENT owner of the frame's
// channel is re-resolved. If it no longer matches the queued peer (moved
// to another node, moved local, or unknown), the frame flushes to
// broadcast — a stale owner is never delivered to blindly.
//
// Default OFF. Enabled only when WSG_HINTED_HANDOFF === 'true' (resolved
// at construction, matching B1's resolveCoalesceFanoutEnabled pattern).
// Unset env → the router's failure path is byte-for-byte today's
// immediate-broadcast fallback.

import {
  HINTED_HANDOFF_MAX_PER_PEER,
  HINTED_HANDOFF_MAX_AGE_MS,
  HINTED_HANDOFF_RETRY_INTERVAL_MS,
} from '../config/constants';

// require() so the CommonJS module resolution path in tsconfig.server.json
// finds the dist file (same pattern as message-router's DC imports).
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { HintedHandoffQueue } = require('distributed-core') as {
  HintedHandoffQueue: new (opts: {
    maxQueueDepth?: number;
    retentionMs?: number;
  }) => {
    start(): Promise<void>;
    stop(): Promise<void>;
    enqueue(targetNodeId: string, payload: Buffer | string): Promise<string>;
    drain(targetNodeId: string): AsyncIterable<HandoffHint>;
    ack(hintId: string): Promise<void>;
    nack(hintId: string): Promise<void>;
    size(): number;
    sizeFor(targetNodeId: string): number;
    on(event: 'hint-expired', cb: (hint: HandoffHint) => void): void;
    on(event: 'queue-full', cb: (evt: { targetNodeId: string; dropped: HandoffHint }) => void): void;
    removeAllListeners(): void;
  };
};

interface HandoffHint {
  id: string;
  targetNodeId: string;
  payload: Buffer;
}

/** A queued owner-routed frame. `seq` is the cluster INCR acquired before
 *  the original (failed) send, so replay preserves the publish-order
 *  sequence the receiver's gap detection saw being allocated. */
export interface HandoffFrame {
  channel: string;
  message: any;
  excludeClientId: string | null;
  seq: number;
}

export type HandoffFallbackReason = 'expired' | 'overflow' | 'ownership_moved';

/** Replays one queued frame to the (re-verified) owner peer. MUST throw
 *  on failure so the drain loop stops and retries on the next tick. */
export type HandoffReplaySend = (peerId: string, frame: HandoffFrame) => Promise<void>;

/** Worst-case path: fan the frame out via Redis broadcast (remote leg
 *  only — local delivery already happened at enqueue time). */
export type HandoffBroadcastFallback = (
  frame: HandoffFrame,
  reason: HandoffFallbackReason,
) => void | Promise<void>;

/** Resolves the CURRENT owner nodeId for a channel (null when unknown /
 *  ownership service unavailable). Consulted before every replay. */
export type HandoffResolveOwner = (channel: string) => string | null;

export interface OwnerSendHandoffOptions {
  replaySend: HandoffReplaySend;
  broadcastFallback: HandoffBroadcastFallback;
  resolveOwner: HandoffResolveOwner;
  /** Override flag resolution (tests). Default: env WSG_HINTED_HANDOFF. */
  enabled?: boolean;
  /** Override per-peer cap (tests). Default: env / HINTED_HANDOFF_MAX_PER_PEER. */
  maxPerPeer?: number;
  /** Override entry TTL (tests). Default: env / HINTED_HANDOFF_MAX_AGE_MS. */
  maxAgeMs?: number;
  /** Override replay-probe interval (tests). Default: env / HINTED_HANDOFF_RETRY_INTERVAL_MS. */
  retryIntervalMs?: number;
  logger?: any;
}

/** Default OFF — only an explicit 'true' enables hinted handoff. */
export function resolveHintedHandoffEnabled(raw?: string | undefined): boolean {
  const value = raw !== undefined ? raw : process.env.WSG_HINTED_HANDOFF;
  return value != null && String(value).trim().toLowerCase() === 'true';
}

function resolvePositiveIntEnv(name: string, fallback: number): number {
  const raw = Number(process.env[name]);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : fallback;
}

export function resolveHandoffMaxPerPeer(): number {
  return resolvePositiveIntEnv('WSG_HINTED_HANDOFF_MAX_PER_PEER', HINTED_HANDOFF_MAX_PER_PEER);
}

export function resolveHandoffMaxAgeMs(): number {
  return resolvePositiveIntEnv('WSG_HINTED_HANDOFF_MAX_AGE_MS', HINTED_HANDOFF_MAX_AGE_MS);
}

export function resolveHandoffRetryIntervalMs(): number {
  return resolvePositiveIntEnv('WSG_HINTED_HANDOFF_RETRY_MS', HINTED_HANDOFF_RETRY_INTERVAL_MS);
}

export class OwnerSendHandoff {
  readonly enabled: boolean;
  readonly maxPerPeer: number;
  readonly maxAgeMs: number;
  readonly retryIntervalMs: number;
  private readonly replaySend: HandoffReplaySend;
  private readonly broadcastFallback: HandoffBroadcastFallback;
  private readonly resolveOwner: HandoffResolveOwner;
  private readonly logger: any;
  private queue: any = null;
  private retryTimer: NodeJS.Timeout | null = null;
  /** Peers that currently (or recently) had queued frames. */
  private readonly pendingPeers = new Set<string>();
  /** Re-entrancy guard so overlapping ticks never double-drain a peer. */
  private readonly drainingPeers = new Set<string>();

  constructor(options: OwnerSendHandoffOptions) {
    this.replaySend = options.replaySend;
    this.broadcastFallback = options.broadcastFallback;
    this.resolveOwner = options.resolveOwner;
    this.logger = options.logger || null;
    this.enabled = options.enabled !== undefined
      ? options.enabled
      : resolveHintedHandoffEnabled();
    this.maxPerPeer = options.maxPerPeer !== undefined
      ? options.maxPerPeer
      : resolveHandoffMaxPerPeer();
    this.maxAgeMs = options.maxAgeMs !== undefined
      ? options.maxAgeMs
      : resolveHandoffMaxAgeMs();
    this.retryIntervalMs = options.retryIntervalMs !== undefined
      ? options.retryIntervalMs
      : resolveHandoffRetryIntervalMs();

    // Flag off → no queue, no timer, zero cost. Every public method
    // short-circuits so the router's failure path is unchanged.
    if (!this.enabled) return;

    this.queue = new HintedHandoffQueue({
      maxQueueDepth: this.maxPerPeer,
      retentionMs: this.maxAgeMs,
    });
    // The queue's expiration sweep emits 'hint-expired' for frames older
    // than maxAgeMs; 'queue-full' carries the oldest frame dropped to
    // admit a new one. Both flush to broadcast — never a silent drop.
    this.queue.on('hint-expired', (hint: HandoffHint) => {
      void this._flushHint(hint, 'expired');
    });
    this.queue.on('queue-full', (evt: { targetNodeId: string; dropped: HandoffHint }) => {
      void this._flushHint(evt.dropped, 'overflow');
    });
    // start() flips the queue's internal started flag synchronously
    // (in-memory store, no dataDir recovery) — safe to fire-and-forget.
    void this.queue.start();

    this.retryTimer = setInterval(() => { void this._tick(); }, this.retryIntervalMs);
    if (this.retryTimer && typeof (this.retryTimer as any).unref === 'function') {
      (this.retryTimer as any).unref();
    }
  }

  /** True when frames are already queued for `peerId` — the router MUST
   *  enqueue behind them instead of sending directly (FIFO discipline). */
  hasPending(peerId: string): boolean {
    return this.enabled && this.queue.sizeFor(peerId) > 0;
  }

  /** Frames currently queued across all peers (observability/tests). */
  get pendingCount(): number {
    return this.enabled ? this.queue.size() : 0;
  }

  /**
   * Queue a frame for an unreachable owner peer. Returns true when the
   * frame was accepted (caller MUST NOT broadcast it — local delivery is
   * still the caller's job); false means the flag is off or the enqueue
   * itself failed, and the caller should fall back to broadcast as today.
   */
  async enqueue(peerId: string, frame: HandoffFrame): Promise<boolean> {
    if (!this.enabled) return false;
    try {
      await this.queue.enqueue(peerId, JSON.stringify(frame));
      this.pendingPeers.add(peerId);
      this._recordMetric('recordHintedHandoffEnqueued');
      this._setDepthGauge();
      return true;
    } catch (err: any) {
      if (this.logger && this.logger.warn) {
        this.logger.warn('owner-send-handoff enqueue failed; caller falls back to broadcast', {
          peerId, channel: frame.channel, error: err && err.message,
        });
      }
      return false;
    }
  }

  /** Force a replay pass now (tests / drain points). */
  async drainNow(): Promise<void> {
    if (!this.enabled) return;
    await this._tick();
  }

  /**
   * Stop the probe timer and the queue's expiration sweep. Queued frames
   * are dropped — on router teardown the Redis client is going away too,
   * so flushing would only error (same posture as FanoutCoalescer).
   */
  shutdown(): void {
    if (!this.enabled) return;
    if (this.retryTimer) {
      clearInterval(this.retryTimer);
      this.retryTimer = null;
    }
    this.queue.removeAllListeners();
    void this.queue.stop();
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private async _tick(): Promise<void> {
    for (const peerId of Array.from(this.pendingPeers)) {
      if (this.drainingPeers.has(peerId)) continue;
      if (this.queue.sizeFor(peerId) === 0) {
        this.pendingPeers.delete(peerId);
        continue;
      }
      await this._drainPeer(peerId);
    }
    this._setDepthGauge();
  }

  private async _drainPeer(peerId: string): Promise<void> {
    this.drainingPeers.add(peerId);
    try {
      for await (const hint of this.queue.drain(peerId)) {
        const frame = this._decode(hint);
        if (!frame) {
          // Unparseable payload — should be impossible (we serialized it);
          // ack so it can't wedge the head of the queue.
          await this.queue.ack(hint.id);
          continue;
        }
        // Ownership re-resolution: never deliver to a stale owner. A null
        // owner also flushes — broadcast reaches whoever owns it now.
        let currentOwner: string | null = null;
        try { currentOwner = this.resolveOwner(frame.channel); } catch (_e) { /* treat as unknown */ }
        if (currentOwner !== peerId) {
          await this.queue.ack(hint.id);
          await this._fallback(frame, 'ownership_moved');
          continue;
        }
        try {
          await this.replaySend(peerId, frame);
        } catch (_sendErr) {
          // Peer still unreachable — keep the frame (and everything behind
          // it) for the next probe tick. nack releases the in-flight slot.
          await this.queue.nack(hint.id);
          break;
        }
        await this.queue.ack(hint.id);
        this._recordMetric('recordHintedHandoffReplayed');
      }
    } finally {
      this.drainingPeers.delete(peerId);
      if (this.queue.sizeFor(peerId) === 0) this.pendingPeers.delete(peerId);
      this._setDepthGauge();
    }
  }

  private async _flushHint(hint: HandoffHint, reason: HandoffFallbackReason): Promise<void> {
    const frame = this._decode(hint);
    this._setDepthGauge();
    if (hint.targetNodeId && this.queue.sizeFor(hint.targetNodeId) === 0) {
      this.pendingPeers.delete(hint.targetNodeId);
    }
    if (!frame) return;
    await this._fallback(frame, reason);
  }

  private async _fallback(frame: HandoffFrame, reason: HandoffFallbackReason): Promise<void> {
    this._recordMetric('recordHintedHandoffBroadcastFallback', reason);
    try {
      await this.broadcastFallback(frame, reason);
    } catch (err: any) {
      // Loud, never silent: the broadcast leg itself failed. Local
      // subscribers already received the frame at enqueue time.
      if (this.logger && this.logger.warn) {
        this.logger.warn('owner-send-handoff broadcast fallback failed', {
          channel: frame.channel, reason, error: err && err.message,
        });
      }
    }
  }

  private _decode(hint: HandoffHint): HandoffFrame | null {
    try {
      const frame = JSON.parse(hint.payload.toString('utf8'));
      return frame && typeof frame.channel === 'string' ? frame : null;
    } catch (_e) {
      return null;
    }
  }

  private _recordMetric(fn: string, reason?: HandoffFallbackReason): void {
    try {
      // eslint-disable-next-line global-require, @typescript-eslint/no-var-requires
      const m = require('../observability/metrics');
      if (m && typeof m[fn] === 'function') {
        if (reason !== undefined) m[fn](reason);
        else m[fn]();
      }
    } catch (_metricsErr) { /* metrics optional */ }
  }

  private _setDepthGauge(): void {
    try {
      // eslint-disable-next-line global-require, @typescript-eslint/no-var-requires
      const m = require('../observability/metrics');
      if (m && typeof m.setHintedHandoffQueueDepth === 'function') {
        m.setHintedHandoffQueueDepth(this.queue ? this.queue.size() : 0);
      }
    } catch (_metricsErr) { /* metrics optional */ }
  }
}
