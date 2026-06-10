// core/fanout-coalescer.ts
//
// B1 (WAVE-PLAN-2026-06-10): flag-gated adoption of distributed-core's
// UpdateCoalescer for presence/cursor outbound fan-out.
//
// Presence and cursor frames are high-rate, latest-wins streams: a client
// emitting 4 cursor frames in 75ms only needs the last one delivered.
// MessageRouter.sendToChannel offers every frame to this wrapper BEFORE
// any fan-out work (local broadcast AND Redis publish), so one coalesced
// frame replaces N on both paths.
//
// Scope is deliberately narrow:
//   - ONLY frames with type 'presence' or 'cursor' are coalescible.
//     Chat/crdt/call frames are owner-routed and semantically lossy to
//     merge — they always pass through untouched.
//   - Latest-wins keyed by (channel, senderClientId, frameType): distinct
//     senders or channels never merge into each other.
//   - Default OFF. Enabled only when WSG_COALESCE_FANOUT === 'true'
//     (resolved at construction, matching cluster-bootstrap's
//     resolveOwnershipRoutingEnabled pattern). Unset env → passthrough,
//     zero behavior change.
//
// Cost when enabled: the FIRST frame in a window is delayed by up to
// windowMs (default 75ms via FANOUT_COALESCE_WINDOW_MS, override with
// WSG_COALESCE_FANOUT_WINDOW_MS). Acceptable for presence/cursor, which
// is why nothing else is in COALESCIBLE_FRAME_TYPES.

import { FANOUT_COALESCE_WINDOW_MS } from '../config/constants';

// require() so the CommonJS module resolution path in tsconfig.server.json
// finds the dist file (same pattern as message-router's DC imports).
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { UpdateCoalescer } = require('distributed-core') as {
  UpdateCoalescer: new <T>(options: {
    windowMs: number;
    onFlush: (key: string, updates: T[]) => void | Promise<void>;
    merge?: (updates: T[]) => T[];
  }) => {
    buffer(key: string, update: T): void;
    flush(key: string): void;
    flushAll(): void;
    cancelAll(): void;
    pendingCount: number;
    pendingUpdatesFor(key: string): number;
  };
};

const COALESCIBLE_FRAME_TYPES: ReadonlySet<string> = new Set(['presence', 'cursor']);

// Key separator — channel names are validated to a safe charset and
// clientIds are gateway-generated, so NUL never collides.
const KEY_SEP = '\u0000';

export interface PendingFrame {
  channel: string;
  message: any;
  excludeClientId: string | null;
}

export type FanoutDispatch = (
  channel: string,
  message: any,
  excludeClientId: string | null,
) => void | Promise<void>;

export interface FanoutCoalescerOptions {
  /** Called once per flushed key with the surviving (latest) frame. */
  dispatch: FanoutDispatch;
  /** Override flag resolution (tests). Default: env WSG_COALESCE_FANOUT. */
  enabled?: boolean;
  /** Override window (tests). Default: env / FANOUT_COALESCE_WINDOW_MS. */
  windowMs?: number;
  logger?: any;
}

/** Default OFF — only an explicit 'true' enables coalescing. */
export function resolveCoalesceFanoutEnabled(raw?: string | undefined): boolean {
  const value = raw !== undefined ? raw : process.env.WSG_COALESCE_FANOUT;
  return value != null && String(value).trim().toLowerCase() === 'true';
}

export function resolveCoalesceWindowMs(): number {
  const raw = Number(process.env.WSG_COALESCE_FANOUT_WINDOW_MS);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : FANOUT_COALESCE_WINDOW_MS;
}

export class FanoutCoalescer {
  readonly enabled: boolean;
  readonly windowMs: number;
  private readonly dispatch: FanoutDispatch;
  private readonly logger: any;
  private readonly coalescer: any;

  constructor(options: FanoutCoalescerOptions) {
    this.dispatch = options.dispatch;
    this.logger = options.logger || null;
    this.enabled = options.enabled !== undefined
      ? options.enabled
      : resolveCoalesceFanoutEnabled();
    this.windowMs = options.windowMs !== undefined
      ? options.windowMs
      : resolveCoalesceWindowMs();

    this.coalescer = new UpdateCoalescer<PendingFrame>({
      windowMs: this.windowMs,
      onFlush: (key: string, updates: PendingFrame[]) => this._onFlush(key, updates),
      // Latest-wins: every frame in the buffer shares the same
      // (channel, sender, frameType) key, so only the newest survives.
      // The pre-merge batch size is stashed on the survivor (our own
      // wrapper object, not the user message) because UpdateCoalescer
      // hands onFlush the POST-merge array — metrics need the raw count.
      merge: (updates: PendingFrame[]) => {
        if (updates.length === 0) return updates;
        const survivor = updates[updates.length - 1]!;
        (survivor as any).__rawCount = updates.length;
        return [survivor];
      },
    });
  }

  /**
   * Offer a frame for coalescing. Returns true when the frame was
   * absorbed into a window (caller MUST NOT fan it out itself); false
   * means passthrough — flag off, or a non-coalescible frame type.
   */
  offer(channel: string, message: any, excludeClientId: string | null = null): boolean {
    if (!this.enabled) return false;
    const frameType = message && typeof message === 'object' ? message.type : undefined;
    if (typeof frameType !== 'string' || !COALESCIBLE_FRAME_TYPES.has(frameType)) return false;
    const sender = this._senderOf(message, excludeClientId);
    const key = channel + KEY_SEP + sender + KEY_SEP + frameType;
    this.coalescer.buffer(key, { channel, message, excludeClientId });
    return true;
  }

  /** Frames currently buffered across all keys (observability/tests). */
  get pendingCount(): number {
    return this.coalescer.pendingCount;
  }

  /** Force-flush every open window (tests / drain points). */
  flushAll(): void {
    this.coalescer.flushAll();
  }

  /**
   * Drop all pending windows without dispatching. Used on router
   * cleanup — presence/cursor frames are ephemeral, and flushing into a
   * torn-down Redis client would just error.
   */
  shutdown(): void {
    this.coalescer.cancelAll();
  }

  private _onFlush(key: string, updates: PendingFrame[]): void | Promise<void> {
    if (updates.length === 0) return;
    // merge() left exactly one survivor carrying the pre-merge count.
    const frame = updates[updates.length - 1]!;
    const rawCount = (frame as any).__rawCount ?? updates.length;
    delete (frame as any).__rawCount;
    this._recordFlush(frame.message?.type, rawCount);
    try {
      return this.dispatch(frame.channel, frame.message, frame.excludeClientId);
    } catch (err: any) {
      // UpdateCoalescer already swallows async rejections; mirror that
      // for sync throws so a bad dispatch can't kill the timer callback.
      if (this.logger && this.logger.warn) {
        this.logger.warn('fanout-coalescer dispatch failed', {
          channel: frame.channel, error: err && err.message,
        });
      }
      return undefined;
    }
  }

  private _senderOf(message: any, excludeClientId: string | null): string {
    if (typeof excludeClientId === 'string' && excludeClientId.length > 0) return excludeClientId;
    const fromFrame = message?.clientId
      ?? message?.cursor?.clientId
      ?? message?.presence?.clientId;
    return typeof fromFrame === 'string' && fromFrame.length > 0 ? fromFrame : '';
  }

  private _recordFlush(frameType: string | undefined, batchSize: number): void {
    try {
      // eslint-disable-next-line global-require, @typescript-eslint/no-var-requires
      const m = require('../observability/metrics');
      if (m && typeof m.recordFanoutCoalesceFlush === 'function') {
        m.recordFanoutCoalesceFlush(frameType, batchSize);
      }
    } catch (_metricsErr) { /* metrics optional */ }
  }
}
