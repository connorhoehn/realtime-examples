// test/mention-notifying-chat-store.test.js
//
// Unit tests for MentionNotifyingChatStore — the decorator that turns an
// @-mention into a notification, closing the FOLLOW-UP recorded in
// notify-route.ts ("wire concrete producers — chat @-mention detection").
//
// The behaviours worth pinning are the ones where a plausible implementation
// does harm: notifying about a message that was never stored, failing a send
// because a notification failed, alerting someone twice for one message, or
// alerting the sender about their own mention.

'use strict';

const {
    MentionNotifyingChatStore,
} = require('../src/realtime-fanout/chat/adapters/MentionNotifyingChatStore');

function makeInner(overrides = {}) {
    return {
        putMessage: jest.fn(async () => {}),
        listMessages: jest.fn(async () => []),
        ...overrides,
    };
}

function makeNotifier(overrides = {}) {
    return { notifyUser: jest.fn(async () => ({})), ...overrides };
}

function makeMessage(overrides = {}) {
    return {
        id: 'msg-1',
        clientId: 'conn-1',
        userId: 'dev-hank',
        channel: 'general',
        message: 'have a look at this',
        timestamp: '2026-09-02T10:00:00.000Z',
        ...overrides,
    };
}

const mentions = (...ids) => ({ metadata: { mentions: ids.map((id) => ({ id, label: id })) } });

describe('MentionNotifyingChatStore', () => {
    it('stores the message before notifying anyone', async () => {
        const order = [];
        const inner = makeInner({ putMessage: jest.fn(async () => { order.push('store'); }) });
        const notifier = makeNotifier({ notifyUser: jest.fn(async () => { order.push('notify'); }) });

        await new MentionNotifyingChatStore({ inner, notifier }).putMessage(
            makeMessage(mentions('dev-nora')),
        );

        // A notification about a message that was never stored would send the
        // reader into an empty conversation.
        expect(order).toEqual(['store', 'notify']);
    });

    it('notifies each mentioned user', async () => {
        const notifier = makeNotifier();
        await new MentionNotifyingChatStore({ inner: makeInner(), notifier }).putMessage(
            makeMessage(mentions('dev-nora', 'dev-sam')),
        );

        expect(notifier.notifyUser).toHaveBeenCalledTimes(2);
        const ids = notifier.notifyUser.mock.calls.map(([id]) => id);
        expect(ids).toEqual(expect.arrayContaining(['dev-nora', 'dev-sam']));
    });

    it('sends a mention notification carrying the channel and message id', async () => {
        const notifier = makeNotifier();
        await new MentionNotifyingChatStore({ inner: makeInner(), notifier }).putMessage(
            makeMessage({ ...mentions('dev-nora'), metadata: { ...mentions('dev-nora').metadata, displayName: 'Hank Anderson' } }),
        );

        const [, input] = notifier.notifyUser.mock.calls[0];
        expect(input.type).toBe('mention');
        expect(input.title).toBe('Hank Anderson mentioned you');
        expect(input.body).toBe('have a look at this');
        expect(input.channel).toBe('general');
        expect(input.payload).toMatchObject({ messageId: 'msg-1', channel: 'general', senderUserId: 'dev-hank' });
    });

    // Mentioning yourself is a formatting choice, not an alert.
    it('never notifies the sender about their own mention', async () => {
        const notifier = makeNotifier();
        await new MentionNotifyingChatStore({ inner: makeInner(), notifier }).putMessage(
            makeMessage(mentions('dev-hank', 'dev-nora')),
        );

        const ids = notifier.notifyUser.mock.calls.map(([id]) => id);
        expect(ids).toEqual(['dev-nora']);
    });

    it('notifies once for a user mentioned twice', async () => {
        const notifier = makeNotifier();
        await new MentionNotifyingChatStore({ inner: makeInner(), notifier }).putMessage(
            makeMessage(mentions('dev-nora', 'dev-nora')),
        );

        expect(notifier.notifyUser).toHaveBeenCalledTimes(1);
    });

    it('caps fan-out so pasting the directory cannot notify everyone', async () => {
        const notifier = makeNotifier();
        const many = Array.from({ length: 50 }, (_, i) => `user-${i}`);
        await new MentionNotifyingChatStore({
            inner: makeInner(),
            notifier,
            maxMentionsPerMessage: 5,
        }).putMessage(makeMessage(mentions(...many)));

        expect(notifier.notifyUser).toHaveBeenCalledTimes(5);
    });

    // The message is already durable; throwing here would tell the sender their
    // message failed when it did not.
    it('does not fail the send when a notification fails', async () => {
        const notifier = makeNotifier({ notifyUser: jest.fn(async () => { throw new Error('redis down'); }) });
        const logger = { error: jest.fn() };

        await expect(
            new MentionNotifyingChatStore({ inner: makeInner(), notifier, logger }).putMessage(
                makeMessage(mentions('dev-nora')),
            ),
        ).resolves.toBeUndefined();

        expect(logger.error).toHaveBeenCalled();
    });

    // A store failure must still fail: the caller has to know nothing persisted.
    it('propagates a store failure', async () => {
        const inner = makeInner({ putMessage: jest.fn(async () => { throw new Error('ddb down'); }) });
        const notifier = makeNotifier();

        await expect(
            new MentionNotifyingChatStore({ inner, notifier }).putMessage(makeMessage(mentions('dev-nora'))),
        ).rejects.toThrow('ddb down');
        expect(notifier.notifyUser).not.toHaveBeenCalled();
    });

    it('notifies nobody for an ordinary message', async () => {
        const notifier = makeNotifier();
        await new MentionNotifyingChatStore({ inner: makeInner(), notifier }).putMessage(makeMessage());
        expect(notifier.notifyUser).not.toHaveBeenCalled();
    });

    // Guesswork about "@Name" in prose is exactly what the structured field
    // exists to avoid.
    it('ignores an @ in the body with no structured mention', async () => {
        const notifier = makeNotifier();
        await new MentionNotifyingChatStore({ inner: makeInner(), notifier }).putMessage(
            makeMessage({ message: 'email me @ work please' }),
        );
        expect(notifier.notifyUser).not.toHaveBeenCalled();
    });

    it('survives a malformed mentions payload', async () => {
        const notifier = makeNotifier();
        const store = new MentionNotifyingChatStore({ inner: makeInner(), notifier });

        await store.putMessage(makeMessage({ metadata: { mentions: 'not-an-array' } }));
        await store.putMessage(makeMessage({ metadata: { mentions: [null, 42, { label: 'no id' }, { id: '' }] } }));

        expect(notifier.notifyUser).not.toHaveBeenCalled();
    });

    it('passes reads straight through', async () => {
        const inner = makeInner({ listMessages: jest.fn(async () => [makeMessage()]) });
        const store = new MentionNotifyingChatStore({ inner, notifier: makeNotifier() });

        await expect(store.listMessages('general', 10)).resolves.toHaveLength(1);
        expect(inner.listMessages).toHaveBeenCalledWith('general', 10);
    });
});
