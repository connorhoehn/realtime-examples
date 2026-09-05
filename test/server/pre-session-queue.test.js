// test/server/pre-session-queue.test.js
//
// EKS finding #8 (.agent/EKS-DISCOVERY-2026-06-11.md) — bounded
// pre-session inbound frame queue.
//
// On a real network the client's `open` event races ahead of the gateway's
// session bootstrap; frames sent in that window used to be dropped silently
// (scenario A: 0/14,846 delivered). Contract under test:
//   1. Frames offered before establish() are queued and replayed IN ORDER.
//   2. The bound is enforced: frame N>max is dropped with a counter, never
//      silently.
//   3. After establish(), frames bypass the queue (direct dispatch).
//   4. Frames arriving mid-drain are appended and replayed in order too —
//      nothing jumps the queue.
//   5. abandon() counts buffered frames as dropped (connection died before
//      session).
//   6. The metric hook ticks wsg_pre_session_frames_total{outcome=...} and
//      the real metrics module renders all three outcome series.
//   7. src/server.ts wires the queue: listener attached synchronously at
//      connection time (before the bootstrap awaits), establish() after the
//      {type:'session'} send, abandon() in the connection-failure path.

'use strict';

const fs = require('fs');
const path = require('path');

const { PreSessionFrameQueue, PRE_SESSION_QUEUE_MAX } =
    require('../../src/core/pre-session-queue');

function makeRecorder() {
    const outcomes = [];
    return { outcomes, record: (o) => outcomes.push(o) };
}

const tick = () => new Promise((r) => setImmediate(r));

describe('PreSessionFrameQueue — buffer + ordered replay (EKS #8)', () => {
    test('frames offered before establish are replayed in arrival order', async () => {
        const { outcomes, record } = makeRecorder();
        const q = new PreSessionFrameQueue({ record });
        const seen = [];

        q.offer('f1');
        q.offer('f2');
        q.offer('f3');
        expect(q.queuedCount).toBe(3);
        expect(seen).toEqual([]); // nothing dispatched yet

        await q.establish(async (f) => { seen.push(f); });

        expect(seen).toEqual(['f1', 'f2', 'f3']);
        expect(outcomes).toEqual(['queued', 'queued', 'queued', 'replayed', 'replayed', 'replayed']);
        expect(q.established).toBe(true);
    });

    test('after establish, frames go straight to the handler (no re-queue)', async () => {
        const { outcomes, record } = makeRecorder();
        const q = new PreSessionFrameQueue({ record });
        const seen = [];
        await q.establish(async (f) => { seen.push(f); });

        q.offer('live-1');
        q.offer('live-2');
        await tick();

        expect(seen).toEqual(['live-1', 'live-2']);
        expect(q.queuedCount).toBe(0);
        // No queued/replayed outcomes for post-session frames.
        expect(outcomes).toEqual([]);
    });

    test('bound enforced: frame beyond max is dropped with a counter', async () => {
        const { outcomes, record } = makeRecorder();
        const q = new PreSessionFrameQueue({ max: 3, record });

        for (let i = 1; i <= 5; i++) q.offer(`f${i}`);

        expect(q.queuedCount).toBe(3);
        expect(q.droppedCount).toBe(2);
        expect(outcomes).toEqual(['queued', 'queued', 'queued', 'dropped', 'dropped']);

        const seen = [];
        await q.establish(async (f) => { seen.push(f); });
        expect(seen).toEqual(['f1', 'f2', 'f3']); // survivors, in order
    });

    test('default bound is PRE_SESSION_QUEUE_MAX (50)', () => {
        expect(PRE_SESSION_QUEUE_MAX).toBe(50);
        const q = new PreSessionFrameQueue();
        for (let i = 0; i < PRE_SESSION_QUEUE_MAX + 7; i++) q.offer(i);
        expect(q.queuedCount).toBe(PRE_SESSION_QUEUE_MAX);
        expect(q.droppedCount).toBe(7);
    });

    test('frames arriving mid-drain are appended, not lost or reordered', async () => {
        const { record } = makeRecorder();
        const q = new PreSessionFrameQueue({ record });
        const seen = [];

        q.offer('f1');
        q.offer('f2');

        const handler = async (f) => {
            seen.push(f);
            if (f === 'f1') {
                // Simulate a frame landing while the drain is awaiting —
                // dispatch is still unset, so it must join the queue tail.
                q.offer('f3');
            }
            await tick();
        };

        await q.establish(handler);
        expect(seen).toEqual(['f1', 'f2', 'f3']);
    });

    test('a throwing handler does not wedge the drain', async () => {
        const q = new PreSessionFrameQueue({});
        const seen = [];
        q.offer('boom');
        q.offer('after');
        await q.establish(async (f) => {
            if (f === 'boom') throw new Error('handler exploded');
            seen.push(f);
        });
        expect(seen).toEqual(['after']);
        expect(q.established).toBe(true);
    });

    test('abandon counts buffered frames as dropped and stops buffering', () => {
        const { outcomes, record } = makeRecorder();
        const q = new PreSessionFrameQueue({ record });
        q.offer('f1');
        q.offer('f2');

        q.abandon();

        expect(q.queuedCount).toBe(0);
        expect(q.droppedCount).toBe(2);
        expect(outcomes).toEqual(['queued', 'queued', 'dropped', 'dropped']);

        q.offer('late');
        expect(q.droppedCount).toBe(3);
    });

    test('a throwing record hook never breaks dispatch', async () => {
        const q = new PreSessionFrameQueue({ record: () => { throw new Error('metrics down'); } });
        const seen = [];
        q.offer('f1');
        await q.establish(async (f) => { seen.push(f); });
        expect(seen).toEqual(['f1']);
    });
});

// ────────────────────────────────────────────────────────────────────────────
// Metric: wsg_pre_session_frames_total{outcome=queued|replayed|dropped}
// ────────────────────────────────────────────────────────────────────────────

describe('wsg_pre_session_frames_total metric', () => {
    const promMetrics = require('../../src/observability/metrics');

    test('all three outcome series are pre-registered and tick on record', () => {
        promMetrics.recordPreSessionFrame('queued');
        promMetrics.recordPreSessionFrame('replayed');
        promMetrics.recordPreSessionFrame('dropped');
        promMetrics.recordPreSessionFrame('bogus-outcome'); // bounded cardinality: ignored

        const text = promMetrics.renderPrometheusText();
        for (const outcome of ['queued', 'replayed', 'dropped']) {
            const re = new RegExp(
                `wsg_pre_session_frames_total\\{[^}]*outcome="${outcome}"[^}]*\\}\\s+(\\d+)`);
            const m = text.match(re);
            expect(m).not.toBeNull();
            expect(Number(m[1])).toBeGreaterThanOrEqual(1);
        }
        expect(text).not.toContain('outcome="bogus-outcome"');
        expect(promMetrics.ALLOWED_PRE_SESSION_FRAME_OUTCOMES)
            .toEqual(['queued', 'replayed', 'dropped']);
    });
});

// ────────────────────────────────────────────────────────────────────────────
// Source-contract: server.ts wiring
// ────────────────────────────────────────────────────────────────────────────

describe('src/server.ts wires the pre-session queue at the right points', () => {
    const SERVER_SRC = fs.readFileSync(
        path.resolve(__dirname, '../../src/server.ts'), 'utf8');

    test('message listener feeds the queue and is attached before the bootstrap try block', () => {
        // The whole fix hinges on the listener existing from the very first
        // tick of the connection handler — BEFORE resolveReconnection /
        // createSession awards the race to the client.
        const handlerStart = SERVER_SRC.indexOf("this.wss.on('connection'");
        expect(handlerStart).toBeGreaterThan(-1);
        const listenerAt = SERVER_SRC.indexOf(
            "ws.on('message', (message: any) => preSessionFrames.offer(message))", handlerStart);
        const resolveAt = SERVER_SRC.indexOf('await resolveReconnection(', handlerStart);
        expect(listenerAt).toBeGreaterThan(handlerStart);
        expect(resolveAt).toBeGreaterThan(-1);
        expect(listenerAt).toBeLessThan(resolveAt);
    });

    test('establish() runs after the {type:\'session\'} welcome is sent', () => {
        const sessionSendAt = SERVER_SRC.indexOf("type: 'session',");
        const establishAt = SERVER_SRC.indexOf('await preSessionFrames.establish(dispatchInboundFrame)');
        expect(sessionSendAt).toBeGreaterThan(-1);
        expect(establishAt).toBeGreaterThan(sessionSendAt);
    });

    test('connection-failure path abandons the queue (frames counted dropped)', () => {
        expect(SERVER_SRC).toContain('preSessionFrames.abandon()');
    });

    test('no bare message listener bypasses the queue in the connection handler', () => {
        // What this guards is a listener that CONSUMES a frame outside the
        // queue. Counting registrations conflated that with listeners that
        // merely observe the event: the liveness sweep added
        // `ws.on('message', () => { ws.isAlive = true; })`, which takes no
        // frame argument and so cannot swallow one, and the count-based
        // assertion failed on a change that was correct.
        //
        // So: exactly one listener that RECEIVES the message — the queue feed.
        const consumers = SERVER_SRC.match(/ws\.on\(\s*['"]message['"]\s*,\s*(?:async\s*)?\(\s*[A-Za-z_$]/g) || [];
        expect(consumers).toHaveLength(1);
        expect(SERVER_SRC).toContain('preSessionFrames.offer(message)');
    });
});
