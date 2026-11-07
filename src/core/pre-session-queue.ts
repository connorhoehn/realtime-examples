// src/core/pre-session-queue.ts
//
// EKS finding #8 (.agent/EKS-DISCOVERY-2026-06-11.md) — bounded
// per-connection pre-session inbound frame queue.
//
// The gateway's connection handler does real I/O between the WS upgrade and
// the {type:'session'} welcome frame: resolveReconnection (Redis),
// createSession (Redis/DDB), per-service onClientConnect hooks. In-process
// (local dev) that window is ~0 and `open` ≈ `session`, so the race is
// invisible. On a real network the client's `open` event wins: frames sent
// immediately after open used to arrive before the server attached its
// `message` listener and were dropped with no error — scenario A on sfu-dev
// delivered 0/14,846 frames until the swarm client was patched to wait for
// {type:'session'}.
//
// realtime-modules 0.15.0 session-gates client-side, but third-party / raw
// WS clients still hit this. Server-side fix: a `message` listener attached
// SYNCHRONOUSLY at connection time feeds this queue; once the session frame
// has been sent, `establish()` replays buffered frames in arrival order and
// flips to direct dispatch. Beyond the bound, frames are dropped WITH a
// counter (wsg_pre_session_frames_total{outcome="dropped"}) — never
// silently.
//
// Ordering guarantee: frames that arrive while establish() is mid-drain are
// appended to the same queue (dispatch is still unset) and picked up by the
// same drain loop; the flip to direct dispatch happens synchronously after
// the queue is observed empty, so no frame can jump ahead of a buffered one.

export const PRE_SESSION_QUEUE_MAX = 50;

/**
 * Package 17: the queue was bounded by frame count only, so 50 frames of
 * 8 MiB each (~400 MiB) could be held per connection before its session
 * existed. Bytes are bounded too.
 */
export const PRE_SESSION_QUEUE_MAX_BYTES = 1024 * 1024;

function frameBytes(frame: any): number {
    if (typeof frame === 'string') return Buffer.byteLength(frame, 'utf8');
    if (frame && typeof frame.length === 'number') return frame.length;
    if (frame && typeof frame.byteLength === 'number') return frame.byteLength;
    return 0;
}

export type PreSessionFrameOutcome = 'queued' | 'replayed' | 'dropped';

export interface PreSessionFrameQueueOptions {
    /** Queue bound; frames beyond it are dropped-with-counter. */
    max?: number;
    /** Byte bound across the buffered frames (package 17). */
    maxBytes?: number;
    /** Metric hook — wired to promMetrics.recordPreSessionFrame. Must not throw. */
    record?: (outcome: PreSessionFrameOutcome) => void;
}

export class PreSessionFrameQueue {
    private readonly max: number;
    private readonly maxBytes: number;
    private bytes = 0;
    private firstFrameWaiter: ((frame: any) => void) | null = null;
    private readonly record: (outcome: PreSessionFrameOutcome) => void;
    private frames: any[] = [];
    private dispatch: ((frame: any) => void) | null = null;
    private abandoned = false;
    private _droppedCount = 0;

    constructor(options: PreSessionFrameQueueOptions = {}) {
        this.max = options.max ?? PRE_SESSION_QUEUE_MAX;
        this.maxBytes = options.maxBytes ?? PRE_SESSION_QUEUE_MAX_BYTES;
        const record = options.record;
        this.record = (outcome) => {
            try { record?.(outcome); } catch (_) { /* metrics must never break dispatch */ }
        };
    }

    /**
     * Entry point for EVERY inbound frame on the connection. Before
     * establish(): buffer (or drop beyond the bound). After: hand straight
     * to the established dispatcher.
     */
    offer(frame: any): void {
        if (this.dispatch) {
            this.dispatch(frame);
            return;
        }
        if (this.firstFrameWaiter) {
            // takeFirstFrame() is waiting for this one; it never enters the queue.
            const waiter = this.firstFrameWaiter;
            this.firstFrameWaiter = null;
            waiter(frame);
            return;
        }
        const size = frameBytes(frame);
        if (this.abandoned || this.frames.length >= this.max || this.bytes + size > this.maxBytes) {
            this._droppedCount++;
            this.record('dropped');
            return;
        }
        this.frames.push(frame);
        this.bytes += size;
        this.record('queued');
    }

    /**
     * Package 17 (session resume in the first frame): resolve with the first
     * frame the connection sends, removed from the queue, or null after
     * `timeoutMs`. Only for use before establish().
     */
    takeFirstFrame(timeoutMs: number): Promise<any | null> {
        if (this.frames.length > 0) {
            const frame = this.frames.shift();
            this.bytes -= frameBytes(frame);
            return Promise.resolve(frame);
        }
        if (this.dispatch || this.abandoned) return Promise.resolve(null);
        return new Promise((resolve) => {
            const timer = setTimeout(() => {
                if (this.firstFrameWaiter === waiter) this.firstFrameWaiter = null;
                resolve(null);
            }, timeoutMs);
            if (typeof (timer as any).unref === 'function') (timer as any).unref();
            const waiter = (frame: any) => { clearTimeout(timer); resolve(frame); };
            this.firstFrameWaiter = waiter;
        });
    }

    /** Put a frame taken with takeFirstFrame() back at the head of the queue. */
    unshift(frame: any): void {
        this.frames.unshift(frame);
        this.bytes += frameBytes(frame);
    }

    /**
     * Session established: replay buffered frames in arrival order through
     * `handler`, then route subsequent frames directly to it. A throwing
     * handler does not wedge the queue — the frame is counted replayed and
     * the drain continues (the server-side handler has its own error frame
     * path and is not expected to throw).
     */
    async establish(handler: (frame: any) => Promise<void> | void): Promise<void> {
        while (this.frames.length > 0) {
            const frame = this.frames.shift();
            this.bytes -= frameBytes(frame);
            this.record('replayed');
            try {
                await handler(frame);
            } catch (_) { /* handler owns its error reporting */ }
        }
        // Synchronous flip immediately after the queue is observed empty —
        // no await between the loop's exit check and this assignment, so no
        // frame can be offered in between (single-threaded event loop).
        this.dispatch = (frame: any) => { void (async () => { try { await handler(frame); } catch (_) { /* handler owns errors */ } })(); };
    }

    /**
     * Connection failed before the session was established — count the
     * buffered frames as dropped and refuse further buffering.
     */
    abandon(): void {
        if (this.dispatch) return; // already established; nothing buffered
        this.abandoned = true;
        for (let i = 0; i < this.frames.length; i++) {
            this._droppedCount++;
            this.record('dropped');
        }
        this.frames = [];
        this.bytes = 0;
    }

    get queuedCount(): number { return this.frames.length; }
    get droppedCount(): number { return this._droppedCount; }
    get established(): boolean { return this.dispatch !== null; }
}
