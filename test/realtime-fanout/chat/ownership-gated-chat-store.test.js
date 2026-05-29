// test/realtime-fanout/chat/ownership-gated-chat-store.test.js
//
// PR-W2.9 — unit tests for OwnershipGatedChatStore.
//
// Mirrors the test shape of test/ownership-gated-snapshot-store.test.js.
// The wrapper sits between @connorhoehn/realtime-modules/chat's
// ChatService (which fires putMessage on every WS-received `chat send`)
// and the gateway's per-channel router (ChannelAwareChatStore). Under
// N>1, only the owner replica's putMessage should hit the underlying
// store; all other replicas must short-circuit silently.
//
// Coverage:
//   - putMessage forwards to inner when isLocal=true.
//   - putMessage no-ops when isLocal=false; metric + log fire; inner
//     receives ZERO calls.
//   - putMessage fails OPEN when isLocal throws (predicate must never
//     break the send path).
//   - Read path (listMessages) always passes through regardless of
//     ownership state (any replica can serve history from DDB).
//   - Ownership handoff race: a putMessage in flight when ownership
//     transfers to another node completes normally (the gate was
//     already consulted; we never abort an in-flight write).
//   - Constructor input validation.
//   - onSkip + logger callbacks are defensive — a throwing metric hook
//     or logger must NOT crash the no-op return.

'use strict';

const {
    OwnershipGatedChatStore,
} = require('../../../src/realtime-fanout/chat/adapters/OwnershipGatedChatStore');

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

function makeInner(overrides = {}) {
    return {
        putMessage: jest.fn(async () => {}),
        listMessages: jest.fn(async () => []),
        ...overrides,
    };
}

function makeLogger() {
    return { debug: jest.fn() };
}

function makeMsg(channel = 'chat:abc', id = 'msg-1') {
    return {
        id,
        clientId: 'client-1',
        channel,
        message: 'hello',
        timestamp: new Date().toISOString(),
    };
}

// ---------------------------------------------------------------------------
// Constructor validation
// ---------------------------------------------------------------------------

describe('OwnershipGatedChatStore — constructor', () => {
    test('throws when inner is missing', () => {
        expect(() => new OwnershipGatedChatStore({ isLocal: () => true }))
            .toThrow(/inner is required/);
    });

    test('throws when isLocal is not a function', () => {
        expect(() => new OwnershipGatedChatStore({ inner: makeInner() }))
            .toThrow(/isLocal must be a function/);
        expect(() => new OwnershipGatedChatStore({
            inner: makeInner(),
            isLocal: 'not-a-fn',
        })).toThrow(/isLocal must be a function/);
    });
});

// ---------------------------------------------------------------------------
// putMessage — owner case
// ---------------------------------------------------------------------------

describe('OwnershipGatedChatStore.putMessage — owner', () => {
    test('forwards to inner when isLocal=true', async () => {
        const inner = makeInner();
        const onSkip = jest.fn();
        const store = new OwnershipGatedChatStore({
            inner,
            isLocal: () => true,
            onSkip,
            logger: makeLogger(),
        });

        const msg = makeMsg('chat:abc');
        await store.putMessage(msg);

        expect(inner.putMessage).toHaveBeenCalledTimes(1);
        expect(inner.putMessage).toHaveBeenCalledWith(msg);
        expect(onSkip).not.toHaveBeenCalled();
    });

    test('treats fail-open (predicate returns truthy non-false) as owner', async () => {
        // The wrapper checks `!== false` so any truthy or undefined value
        // is treated as owner. This is the contract — predicate fails OPEN.
        const inner = makeInner();
        const store = new OwnershipGatedChatStore({
            inner,
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            isLocal: () => /** @type {any} */ (undefined),
        });
        await store.putMessage(makeMsg());
        expect(inner.putMessage).toHaveBeenCalledTimes(1);
    });
});

// ---------------------------------------------------------------------------
// putMessage — non-owner case
// ---------------------------------------------------------------------------

describe('OwnershipGatedChatStore.putMessage — non-owner', () => {
    test('no-ops when isLocal=false; inner receives ZERO calls', async () => {
        const inner = makeInner();
        const store = new OwnershipGatedChatStore({
            inner,
            isLocal: () => false,
        });

        const msg = makeMsg('chat:abc');
        await store.putMessage(msg);

        expect(inner.putMessage).not.toHaveBeenCalled();
    });

    test('fires onSkip("not_owner", channelId) on skip', async () => {
        const inner = makeInner();
        const onSkip = jest.fn();
        const store = new OwnershipGatedChatStore({
            inner,
            isLocal: () => false,
            onSkip,
        });

        await store.putMessage(makeMsg('chat:abc'));

        expect(onSkip).toHaveBeenCalledTimes(1);
        expect(onSkip).toHaveBeenCalledWith('not_owner', 'chat:abc');
    });

    test('emits a debug breadcrumb on skip when logger is provided', async () => {
        const inner = makeInner();
        const logger = makeLogger();
        const store = new OwnershipGatedChatStore({
            inner,
            isLocal: () => false,
            logger,
        });

        await store.putMessage(makeMsg('chat:abc', 'msg-7'));

        expect(logger.debug).toHaveBeenCalledTimes(1);
        const [msg, ctx] = logger.debug.mock.calls[0];
        expect(msg).toMatch(/skipped non-owner write/);
        expect(ctx).toMatchObject({
            channelId: 'chat:abc',
            messageId: 'msg-7',
            reason: 'not_owner',
        });
    });

    test('resolves with undefined (matches ChatStore.putMessage contract)', async () => {
        const inner = makeInner();
        const store = new OwnershipGatedChatStore({
            inner,
            isLocal: () => false,
        });
        const ret = await store.putMessage(makeMsg());
        expect(ret).toBeUndefined();
    });

    test('throwing onSkip does not break the no-op return', async () => {
        const inner = makeInner();
        const store = new OwnershipGatedChatStore({
            inner,
            isLocal: () => false,
            onSkip: () => { throw new Error('boom'); },
        });
        await expect(store.putMessage(makeMsg())).resolves.toBeUndefined();
        expect(inner.putMessage).not.toHaveBeenCalled();
    });

    test('throwing logger.debug does not break the no-op return', async () => {
        const inner = makeInner();
        const store = new OwnershipGatedChatStore({
            inner,
            isLocal: () => false,
            logger: { debug: () => { throw new Error('boom'); } },
        });
        await expect(store.putMessage(makeMsg())).resolves.toBeUndefined();
        expect(inner.putMessage).not.toHaveBeenCalled();
    });
});

// ---------------------------------------------------------------------------
// putMessage — fail-OPEN on predicate throw
// ---------------------------------------------------------------------------

describe('OwnershipGatedChatStore.putMessage — predicate failure', () => {
    test('forwards to inner when isLocal throws (fail-OPEN)', async () => {
        const inner = makeInner();
        const onSkip = jest.fn();
        const store = new OwnershipGatedChatStore({
            inner,
            isLocal: () => { throw new Error('predicate boom'); },
            onSkip,
        });

        await store.putMessage(makeMsg());

        expect(inner.putMessage).toHaveBeenCalledTimes(1);
        expect(onSkip).not.toHaveBeenCalled();
    });
});

// ---------------------------------------------------------------------------
// listMessages — pure pass-through
// ---------------------------------------------------------------------------

describe('OwnershipGatedChatStore.listMessages — read pass-through', () => {
    test('forwards to inner regardless of isLocal=true', async () => {
        const sample = [makeMsg()];
        const inner = makeInner({ listMessages: jest.fn(async () => sample) });
        const store = new OwnershipGatedChatStore({
            inner,
            isLocal: () => true,
        });

        const out = await store.listMessages('chat:abc', 10);
        expect(out).toBe(sample);
        expect(inner.listMessages).toHaveBeenCalledWith('chat:abc', 10);
    });

    test('forwards to inner even when isLocal=false (history is safe on any replica)', async () => {
        const sample = [makeMsg()];
        const inner = makeInner({ listMessages: jest.fn(async () => sample) });
        const store = new OwnershipGatedChatStore({
            inner,
            isLocal: () => false,
        });

        const out = await store.listMessages('chat:abc', 5);
        expect(out).toBe(sample);
        expect(inner.listMessages).toHaveBeenCalledTimes(1);
    });
});

// ---------------------------------------------------------------------------
// Ownership handoff race
// ---------------------------------------------------------------------------

describe('OwnershipGatedChatStore — ownership handoff race', () => {
    test('in-flight putMessage completes against inner even if ownership transfers mid-write', async () => {
        // The gate is consulted ONCE before the inner call. After that we
        // do not re-check; this matches the snapshot-store contract.
        let owns = true;
        let resolveInner;
        const inner = {
            putMessage: jest.fn(() => new Promise((res) => { resolveInner = res; })),
            listMessages: jest.fn(),
        };
        const store = new OwnershipGatedChatStore({
            inner,
            isLocal: () => owns,
        });

        const p = store.putMessage(makeMsg());
        // Simulate ownership transfer while inner.putMessage is mid-flight.
        owns = false;
        // Inner still resolves; the wrapper does NOT abort.
        resolveInner();
        await p;

        expect(inner.putMessage).toHaveBeenCalledTimes(1);
    });
});
