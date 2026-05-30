// test/ownership-gated-chat-store.test.js
//
// PR-W2.9 — unit tests for OwnershipGatedChatStore.
//
// The wrapper sits between @connorhoehn/realtime-modules/chat's
// ChatService and the gateway's ChannelAwareChatStore (DDB). Under N>1,
// only the owner replica's putMessage should hit DDB; all other replicas
// must short-circuit silently. Reads (listMessages) always pass through.
//
// Coverage mirrors the W2.10 sibling (OwnershipGatedHotCache) and the
// W2.2 sibling (OwnershipGatedSnapshotStore):
//   - Constructor input validation (missing opts, missing inner, non-fn isLocal).
//   - putMessage forwards the full ChatMessage to inner when isLocal=true.
//   - putMessage no-ops when isLocal=false; metric + debug log fire with
//     {channelId, messageId, reason} context; inner receives ZERO calls.
//   - putMessage fails OPEN when isLocal throws (predicate must never
//     break the library's send loop).
//   - Metric / log callbacks are wrapped in try-catch so a buggy hook
//     can't break the send path.
//   - listMessages always passes through regardless of ownership (history
//     reads are safe on any replica; DDB is single-source-of-truth and
//     ChatService's LRU is per-node).

'use strict';

const {
    OwnershipGatedChatStore,
} = require('../src/realtime-fanout/chat/adapters/OwnershipGatedChatStore');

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

function makeMessage(overrides = {}) {
    return {
        id: 'msg-abc',
        clientId: 'conn-xyz',
        channel: 'chat:room-42',
        message: 'hello',
        timestamp: '2026-05-30T23:00:00.000Z',
        ...overrides,
    };
}

// ---------------------------------------------------------------------------
// Constructor validation
// ---------------------------------------------------------------------------

describe('OwnershipGatedChatStore — constructor', () => {
    test('throws when opts is missing entirely', () => {
        expect(() => new OwnershipGatedChatStore())
            .toThrow(/inner is required/);
    });

    test('throws when inner is missing', () => {
        expect(() => new OwnershipGatedChatStore({ isLocal: () => true }))
            .toThrow(/inner is required/);
    });

    test('throws when isLocal is not a function', () => {
        expect(() => new OwnershipGatedChatStore({ inner: makeInner() }))
            .toThrow(/isLocal must be a function/);
        expect(() => new OwnershipGatedChatStore({
            inner: makeInner(),
            isLocal: 'truthy-but-not-a-function',
        })).toThrow(/isLocal must be a function/);
    });
});

// ---------------------------------------------------------------------------
// putMessage — owner path
// ---------------------------------------------------------------------------

describe('OwnershipGatedChatStore.putMessage — owner path', () => {
    test('isLocal=true forwards the full ChatMessage to inner.putMessage', async () => {
        const inner = makeInner();
        const store = new OwnershipGatedChatStore({
            inner,
            isLocal: () => true,
        });
        const msg = makeMessage();
        await store.putMessage(msg);
        expect(inner.putMessage).toHaveBeenCalledTimes(1);
        expect(inner.putMessage).toHaveBeenCalledWith(msg);
    });

    test('isLocal predicate is consulted with the message channel id', async () => {
        const inner = makeInner();
        const isLocal = jest.fn(() => true);
        const store = new OwnershipGatedChatStore({ inner, isLocal });
        await store.putMessage(makeMessage({ channel: 'chat:room-99' }));
        expect(isLocal).toHaveBeenCalledTimes(1);
        expect(isLocal).toHaveBeenCalledWith('chat:room-99');
    });
});

// ---------------------------------------------------------------------------
// putMessage — non-owner path
// ---------------------------------------------------------------------------

describe('OwnershipGatedChatStore.putMessage — non-owner skip path', () => {
    test('isLocal=false short-circuits, fires onSkip + debug log with structured ctx', async () => {
        const inner = makeInner();
        const onSkip = jest.fn();
        const logger = makeLogger();
        const store = new OwnershipGatedChatStore({
            inner,
            isLocal: () => false,
            onSkip,
            logger,
        });

        await store.putMessage(makeMessage({
            id: 'msg-skip-1',
            channel: 'chat:room-42',
        }));

        expect(inner.putMessage).not.toHaveBeenCalled();
        expect(onSkip).toHaveBeenCalledTimes(1);
        expect(onSkip).toHaveBeenCalledWith('not_owner', 'chat:room-42');
        expect(logger.debug).toHaveBeenCalledWith(
            expect.stringContaining('skipped non-owner write'),
            {
                channelId: 'chat:room-42',
                messageId: 'msg-skip-1',
                reason: 'not_owner',
            }
        );
    });

    test('skip resolves cleanly when onSkip is undefined', async () => {
        const inner = makeInner();
        const store = new OwnershipGatedChatStore({
            inner,
            isLocal: () => false,
        });
        await expect(store.putMessage(makeMessage()))
            .resolves.toBeUndefined();
        expect(inner.putMessage).not.toHaveBeenCalled();
    });

    test('skip resolves cleanly when logger is undefined', async () => {
        const inner = makeInner();
        const onSkip = jest.fn();
        const store = new OwnershipGatedChatStore({
            inner,
            isLocal: () => false,
            onSkip,
        });
        await expect(store.putMessage(makeMessage()))
            .resolves.toBeUndefined();
        expect(inner.putMessage).not.toHaveBeenCalled();
        expect(onSkip).toHaveBeenCalledTimes(1);
    });
});

// ---------------------------------------------------------------------------
// putMessage — fail-OPEN
// ---------------------------------------------------------------------------

describe('OwnershipGatedChatStore.putMessage — fail-OPEN safeguards', () => {
    test('isLocal throws → write proceeds to inner (predicate cannot break the send loop)', async () => {
        const inner = makeInner();
        const store = new OwnershipGatedChatStore({
            inner,
            isLocal: () => {
                throw new Error('predicate boom');
            },
        });
        await store.putMessage(makeMessage());
        expect(inner.putMessage).toHaveBeenCalledTimes(1);
    });

    test('isLocal returns non-strict-false (truthy/undefined) → treated as owner', async () => {
        // The wrapper treats `isLocal(...) !== false` as ownership, so any
        // truthy or `undefined` return must forward the write — defensive
        // against a predicate that returns Promise<bool>, "true", 1, etc.
        const inner = makeInner();
        const store = new OwnershipGatedChatStore({
            inner,
            isLocal: () => undefined,
        });
        await store.putMessage(makeMessage());
        expect(inner.putMessage).toHaveBeenCalledTimes(1);
    });
});

// ---------------------------------------------------------------------------
// putMessage — metric / log fail-soft
// ---------------------------------------------------------------------------

describe('OwnershipGatedChatStore.putMessage — metric/log fail-soft', () => {
    test('onSkip throwing does not break the skip path', async () => {
        const inner = makeInner();
        const onSkip = jest.fn(() => {
            throw new Error('metric exporter dead');
        });
        const store = new OwnershipGatedChatStore({
            inner,
            isLocal: () => false,
            onSkip,
        });
        await expect(store.putMessage(makeMessage()))
            .resolves.toBeUndefined();
        expect(inner.putMessage).not.toHaveBeenCalled();
    });

    test('logger.debug throwing does not break the skip path', async () => {
        const inner = makeInner();
        const logger = {
            debug: jest.fn(() => {
                throw new Error('logger transport dead');
            }),
        };
        const store = new OwnershipGatedChatStore({
            inner,
            isLocal: () => false,
            logger,
        });
        await expect(store.putMessage(makeMessage()))
            .resolves.toBeUndefined();
        expect(inner.putMessage).not.toHaveBeenCalled();
    });
});

// ---------------------------------------------------------------------------
// listMessages — pass-through
// ---------------------------------------------------------------------------

describe('OwnershipGatedChatStore.listMessages — pass-through', () => {
    test('forwards channel + limit to inner regardless of ownership', async () => {
        const inner = makeInner({
            listMessages: jest.fn(async () => [makeMessage()]),
        });
        const store = new OwnershipGatedChatStore({
            inner,
            isLocal: () => false,
        });
        const out = await store.listMessages('chat:room-42', 50);
        expect(inner.listMessages).toHaveBeenCalledTimes(1);
        expect(inner.listMessages).toHaveBeenCalledWith('chat:room-42', 50);
        expect(out).toHaveLength(1);
    });

    test('listMessages does not consult isLocal (history reads are safe everywhere)', async () => {
        const inner = makeInner();
        const isLocal = jest.fn(() => false);
        const store = new OwnershipGatedChatStore({ inner, isLocal });
        await store.listMessages('chat:room-42', 10);
        expect(isLocal).not.toHaveBeenCalled();
    });
});
