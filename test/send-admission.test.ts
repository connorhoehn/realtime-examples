// test/send-admission.test.ts
//
// EKS finding #15 (WSG_SEND_ADMISSION): unit tests for the flag-gated
// node-wide aggregate send-admission controller (src/core/send-admission.ts)
// plus the MessageRouter.validateAndRateLimit interception point.
//
// Coverage:
//   - classifyAdmissionFrame: only {chat,send} + {crdt,update} are admission
//     frames; subscribes/history/presence/cursor/awareness/call → null.
//   - flag OFF (default): under- AND over-rate both admit; bucket never
//     mutates; verdict has no retryAfterMs.
//   - flag ON, under-rate: every send admitted.
//   - flag ON, over-rate: excess sends rejected with a bounded retryAfterMs
//     (100..5000) and correct admitted/rejected counts.
//   - retryAfterMs derives from the deficit and stays in bounds.
//   - MessageRouter: presence/cursor frames are NEVER admission-checked even
//     under a starved bucket; lossless frames over-rate get a
//     SEND_REJECTED_OVERLOAD error frame and are not dispatched.
//   - flag off through the router = byte-identical (no error frame, message
//     returned for dispatch).

'use strict';

import {
    SendAdmissionController,
    classifyAdmissionFrame,
    resolveSendAdmissionEnabled,
    resolveSendAdmissionRate,
    resolveSendAdmissionBurst,
} from '../src/core/send-admission';
import {
    SEND_ADMISSION_RATE_FRAMES_PER_SEC,
    SEND_ADMISSION_BURST_FRAMES,
} from '../src/config/constants';

const MessageRouter = require('../src/core/message-router');

class NoopLogger {
    debug() {} info() {} warn() {} error() {}
}

// ---------------------------------------------------------------------------
// classifyAdmissionFrame
// ---------------------------------------------------------------------------

describe('classifyAdmissionFrame', () => {
    test('chat send → "chat"; crdt update → "crdt"', () => {
        expect(classifyAdmissionFrame('chat', 'send')).toBe('chat');
        expect(classifyAdmissionFrame('crdt', 'update')).toBe('crdt');
    });

    test('non-lossless / read-shaped frames are NEVER admission frames', () => {
        // presence / cursor — latest-wins, handled by coalescer + egress shed.
        expect(classifyAdmissionFrame('presence', 'update')).toBeNull();
        expect(classifyAdmissionFrame('cursor', 'update')).toBeNull();
        // crdt awareness is NOT the lossless document-update path.
        expect(classifyAdmissionFrame('crdt', 'awareness')).toBeNull();
        // subscribes / history / joins are not publishes.
        expect(classifyAdmissionFrame('chat', 'join')).toBeNull();
        expect(classifyAdmissionFrame('chat', 'history')).toBeNull();
        expect(classifyAdmissionFrame('crdt', 'subscribe')).toBeNull();
        // call signaling has its own tight per-client cap.
        expect(classifyAdmissionFrame('call', 'invite')).toBeNull();
        // garbage / wrong types.
        expect(classifyAdmissionFrame('chat', undefined)).toBeNull();
        expect(classifyAdmissionFrame(undefined, 'send')).toBeNull();
        expect(classifyAdmissionFrame(42, 7)).toBeNull();
    });
});

// ---------------------------------------------------------------------------
// resolve* env helpers
// ---------------------------------------------------------------------------

describe('resolve* env helpers', () => {
    test('enabled: default OFF, only explicit true enables', () => {
        expect(resolveSendAdmissionEnabled('')).toBe(false);
        expect(resolveSendAdmissionEnabled('false')).toBe(false);
        expect(resolveSendAdmissionEnabled('1')).toBe(false);
        expect(resolveSendAdmissionEnabled('true')).toBe(true);
        expect(resolveSendAdmissionEnabled(' TRUE ')).toBe(true);
    });

    test('rate / burst fall back to constants on bad input', () => {
        expect(resolveSendAdmissionRate('')).toBe(SEND_ADMISSION_RATE_FRAMES_PER_SEC);
        expect(resolveSendAdmissionRate('0')).toBe(SEND_ADMISSION_RATE_FRAMES_PER_SEC);
        expect(resolveSendAdmissionRate('-5')).toBe(SEND_ADMISSION_RATE_FRAMES_PER_SEC);
        expect(resolveSendAdmissionRate('nope')).toBe(SEND_ADMISSION_RATE_FRAMES_PER_SEC);
        expect(resolveSendAdmissionRate('150')).toBe(150);
        expect(resolveSendAdmissionBurst('')).toBe(SEND_ADMISSION_BURST_FRAMES);
        expect(resolveSendAdmissionBurst('250')).toBe(250);
    });
});

// ---------------------------------------------------------------------------
// SendAdmissionController — flag off
// ---------------------------------------------------------------------------

describe('SendAdmissionController — flag OFF', () => {
    test('under- and over-rate both admit; no retryAfterMs; bucket inert', () => {
        const c = new SendAdmissionController({ enabled: false, rate: 1, burst: 1 });
        // Far exceed the (nominal) rate — every call still admits.
        for (let i = 0; i < 50; i++) {
            const v = c.shouldAdmit('chat');
            expect(v.admitted).toBe(true);
            expect(v.retryAfterMs).toBeUndefined();
        }
        // available() reports 0 (no bucket allocated when disabled).
        expect(c.available()).toBe(0);
    });
});

// ---------------------------------------------------------------------------
// SendAdmissionController — flag on
// ---------------------------------------------------------------------------

describe('SendAdmissionController — flag ON', () => {
    test('under-rate admits all', () => {
        // rate 100/s, burst 10. Advance the injected clock so refill keeps the
        // bucket from emptying: consume 1 every 50ms (= 20/s, well under 100/s).
        let t = 1_000_000;
        const c = new SendAdmissionController({ enabled: true, rate: 100, burst: 10, now: () => t });
        for (let i = 0; i < 40; i++) {
            const v = c.shouldAdmit('chat');
            expect(v.admitted).toBe(true);
            t += 50; // 50ms between sends → 20/s
        }
    });

    test('over-rate rejects the excess with a bounded retryAfterMs', () => {
        // Frozen clock: no refill. burst 5 → first 5 admit, rest reject.
        const t = 2_000_000;
        const c = new SendAdmissionController({ enabled: true, rate: 100, burst: 5, now: () => t });
        let admitted = 0;
        let rejected = 0;
        const retryAfters: number[] = [];
        for (let i = 0; i < 20; i++) {
            const v = c.shouldAdmit('chat');
            if (v.admitted) {
                admitted++;
                expect(v.retryAfterMs).toBeUndefined();
            } else {
                rejected++;
                expect(typeof v.retryAfterMs).toBe('number');
                retryAfters.push(v.retryAfterMs as number);
            }
        }
        expect(admitted).toBe(5);
        expect(rejected).toBe(15);
        // retryAfterMs bounded 100..5000 inclusive.
        for (const r of retryAfters) {
            expect(r).toBeGreaterThanOrEqual(100);
            expect(r).toBeLessThanOrEqual(5000);
        }
    });

    test('retryAfterMs reflects the deficit but is clamped to the floor', () => {
        // rate 100/s: refilling 1 token takes 10ms (1/100 s). That is below the
        // 100ms floor, so a just-emptied bucket reports the 100ms minimum.
        const t = 3_000_000;
        const c = new SendAdmissionController({ enabled: true, rate: 100, burst: 1, now: () => t });
        expect(c.shouldAdmit('crdt').admitted).toBe(true); // drains the single token
        const v = c.shouldAdmit('crdt');
        expect(v.admitted).toBe(false);
        expect(v.retryAfterMs).toBe(100); // clamped to floor
    });

    test('a slow refill rate pushes retryAfterMs above the floor', () => {
        // rate 2/s → 1 token refills in 500ms, above the 100ms floor and below
        // the 5000ms ceiling.
        const t = 4_000_000;
        const c = new SendAdmissionController({ enabled: true, rate: 2, burst: 1, now: () => t });
        expect(c.shouldAdmit('chat').admitted).toBe(true);
        const v = c.shouldAdmit('chat');
        expect(v.admitted).toBe(false);
        expect(v.retryAfterMs).toBe(500);
    });

    test('refill restores admission after the clock advances', () => {
        let t = 5_000_000;
        const c = new SendAdmissionController({ enabled: true, rate: 10, burst: 1, now: () => t });
        expect(c.shouldAdmit('chat').admitted).toBe(true);  // token 1
        expect(c.shouldAdmit('chat').admitted).toBe(false); // empty
        t += 100; // 100ms @ 10/s = 1 token
        expect(c.shouldAdmit('chat').admitted).toBe(true);  // refilled
    });
});

// ---------------------------------------------------------------------------
// MessageRouter integration — interception point
// ---------------------------------------------------------------------------

describe('MessageRouter.validateAndRateLimit — send-admission interception', () => {
    function makeRouter() {
        const router = new MessageRouter(
            // minimal nodeManager: registerClient is all that's exercised.
            { registerClient: jest.fn(), addUserClient: undefined },
            null, null, new NoopLogger(),
        );
        // Spy on sendError so we can assert the overload frame without a socket.
        const errors: any[] = [];
        jest.spyOn(router, 'sendError').mockImplementation((...args: any[]) => {
            errors.push(args);
        });
        return { router, errors };
    }

    afterEach(() => {
        delete process.env.WSG_SEND_ADMISSION;
        delete process.env.WSG_SEND_ADMISSION_RATE;
        delete process.env.WSG_SEND_ADMISSION_BURST;
    });

    function frame(service: string, action: string, extra: any = {}) {
        return JSON.stringify({ service, action, channel: 'room1', ...extra });
    }

    test('flag OFF → lossless over-rate still admitted; no error frame (byte-identical)', async () => {
        delete process.env.WSG_SEND_ADMISSION;
        const { router, errors } = makeRouter();
        try {
            expect(router._sendAdmission.enabled).toBe(false);
            for (let i = 0; i < 30; i++) {
                const msg = await router.validateAndRateLimit('c1', frame('chat', 'send', { message: { text: 'hi' } }));
                expect(msg).not.toBeNull();
            }
            // No SEND_REJECTED_OVERLOAD frames.
            expect(errors.filter((e) => e[1] === 'SEND_REJECTED_OVERLOAD')).toHaveLength(0);
        } finally {
            await router.cleanup();
        }
    });

    test('flag ON → lossless under-rate admits all', async () => {
        process.env.WSG_SEND_ADMISSION = 'true';
        process.env.WSG_SEND_ADMISSION_RATE = '1000';
        process.env.WSG_SEND_ADMISSION_BURST = '1000';
        const { router, errors } = makeRouter();
        try {
            expect(router._sendAdmission.enabled).toBe(true);
            for (let i = 0; i < 20; i++) {
                const msg = await router.validateAndRateLimit('c1', frame('chat', 'send', { message: { text: 'hi' } }));
                expect(msg).not.toBeNull();
            }
            expect(errors.filter((e) => e[1] === 'SEND_REJECTED_OVERLOAD')).toHaveLength(0);
        } finally {
            await router.cleanup();
        }
    });

    test('flag ON → lossless over-rate rejected with SEND_REJECTED_OVERLOAD + retryAfterMs', async () => {
        process.env.WSG_SEND_ADMISSION = 'true';
        process.env.WSG_SEND_ADMISSION_RATE = '1';   // negligible refill in test wall-time
        process.env.WSG_SEND_ADMISSION_BURST = '3';  // first 3 admit
        const { router, errors } = makeRouter();
        try {
            const results: (object | null)[] = [];
            for (let i = 0; i < 10; i++) {
                results.push(await router.validateAndRateLimit('c1', frame('chat', 'send', { message: { text: 'hi' } })));
            }
            const admitted = results.filter((r) => r !== null).length;
            const rejected = results.filter((r) => r === null).length;
            expect(admitted).toBe(3);
            expect(rejected).toBe(7);

            const overloadFrames = errors.filter((e) => e[1] === 'SEND_REJECTED_OVERLOAD');
            expect(overloadFrames).toHaveLength(7);
            // sendError(clientId, code, message, details)
            const [, code, , details] = overloadFrames[0];
            expect(code).toBe('SEND_REJECTED_OVERLOAD');
            expect(details.frameClass).toBe('chat');
            expect(typeof details.retryAfterMs).toBe('number');
            expect(details.retryAfterMs).toBeGreaterThanOrEqual(100);
            expect(details.retryAfterMs).toBeLessThanOrEqual(5000);
        } finally {
            await router.cleanup();
        }
    });

    test('flag ON → presence + cursor are NEVER admission-checked even with a starved bucket', async () => {
        process.env.WSG_SEND_ADMISSION = 'true';
        process.env.WSG_SEND_ADMISSION_RATE = '1';
        process.env.WSG_SEND_ADMISSION_BURST = '1'; // bucket empties after 1 lossless send
        const { router, errors } = makeRouter();
        try {
            // Drain the bucket with one chat send.
            await router.validateAndRateLimit('c1', frame('chat', 'send', { message: { text: 'hi' } }));
            // Now the bucket is empty — but presence/cursor must still admit,
            // because they are not admission frames.
            for (let i = 0; i < 25; i++) {
                const p = await router.validateAndRateLimit('c1', frame('presence', 'update', { presence: { status: 'online' } }));
                expect(p).not.toBeNull();
                const cur = await router.validateAndRateLimit('c1', frame('cursor', 'update', { cursor: { x: i, y: i } }));
                expect(cur).not.toBeNull();
                // crdt awareness is also not admission-checked.
                const aware = await router.validateAndRateLimit('c1', frame('crdt', 'awareness', { update: 'x' }));
                expect(aware).not.toBeNull();
            }
            // The ONLY overload rejections are for lossless frames (here: a
            // subsequent chat send), never presence/cursor/awareness.
            const cr = await router.validateAndRateLimit('c1', frame('crdt', 'update', { update: 'AQ==' }));
            expect(cr).toBeNull();
            const overloadFrames = errors.filter((e) => e[1] === 'SEND_REJECTED_OVERLOAD');
            // Exactly one — the crdt update; no presence/cursor/awareness rejections.
            expect(overloadFrames).toHaveLength(1);
            expect(overloadFrames[0][3].frameClass).toBe('crdt');
        } finally {
            await router.cleanup();
        }
    });
});
