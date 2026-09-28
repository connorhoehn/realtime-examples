// NFR #29 — deck-revise last-state replay.
//
// `pipeline:run:deck-revise:<documentId>` carried phases live only: a tab
// that subscribed, reconnected or landed on another replica mid-revise saw
// nothing until the next phase event, and one that missed `completed` kept
// "Generating…" up until the 60 s stale mark. The bridge now keeps the latest
// revise state per document (locally + the shared cache Redis, short TTL) and
// PipelineService serves it, marked `replay: true`, right after the
// `subscribed` ack of a subscribe allowed onto that channel.

'use strict';

const EventEmitter = require('events');
const PipelineService = require('../src/services/pipeline-service');
const { DeckReviseLastEventStore, deckReviseDocumentOf } = require('../src/pipeline-bridge/deck-revise-replay');

class MockMessageRouter {
    constructor() { this.sent = []; }
    async subscribeToChannel() {}
    async unsubscribeFromChannel() {}
    async sendToChannel() {}
    sendToClient(clientId, message) { this.sent.push({ clientId, message }); }
}

class MockKv {
    constructor() { this.map = new Map(); this.isReady = true; this.sets = []; }
    async set(key, value, opts) { this.sets.push({ key, opts }); this.map.set(key, value); }
    async get(key) { return this.map.get(key) ?? null; }
}

const quiet = { debug() {}, info() {}, warn() {}, error() {} };
const DOC = 'doc-29';
const CH = `pipeline:run:deck-revise:${DOC}`;
const phase = (name, extra = {}) => ({
    eventType: `pipeline.deck.revise.${name}`,
    payload: { runId: `deck-revise:${DOC}`, documentId: DOC, ...extra },
});

function make(store) {
    const router = new MockMessageRouter();
    const service = new PipelineService(router, quiet, null, { eventSource: new EventEmitter() });
    service.deckReviseLast = store;
    const framesFor = (clientId) => router.sent.filter((s) => s.clientId === clientId).map((s) => s.message);
    return { router, service, framesFor };
}

describe('DeckReviseLastEventStore (NFR #29)', () => {
    test('keeps the four revise states and ignores notices and other events', async () => {
        const store = new DeckReviseLastEventStore();
        expect(store.observe('pipeline.deck.revise.started', { runId: `deck-revise:${DOC}` })).toBe(DOC);
        expect(store.observe('pipeline.deck.revise.phase', { runId: `deck-revise:${DOC}`, phase: 'asking-model' })).toBe(DOC);
        expect(store.observe('pipeline.deck.revise.revision-written', { runId: `deck-revise:${DOC}`, revisionId: 'v2' })).toBeNull();
        expect(store.observe('pipeline.run.started', { runId: 'r1' })).toBeNull();
        expect(store.observe('pipeline.deck.revise.phase', { runId: 'not-a-deck-revise' })).toBeNull();
        const last = await store.get(DOC);
        expect(last.eventType).toBe('pipeline.deck.revise.phase');
        expect(last.payload.phase).toBe('asking-model');
    });

    test('an entry older than the TTL is gone', async () => {
        let now = 1_000_000;
        const store = new DeckReviseLastEventStore(null, 60, 2_000, () => now);
        store.observe('pipeline.deck.revise.started', { runId: `deck-revise:${DOC}` });
        now += 59_000;
        expect(await store.get(DOC)).not.toBeNull();
        now += 2_000;
        expect(await store.get(DOC)).toBeNull();
    });

    test('with a cache Redis the latest event is shared: another replica reads it back with the TTL set', async () => {
        const kv = new MockKv();
        const a = new DeckReviseLastEventStore(kv);
        const b = new DeckReviseLastEventStore(kv);
        a.observe('pipeline.deck.revise.completed', { runId: `deck-revise:${DOC}`, revisionId: 'v3' }, { seq: 7, eventId: 'e7' });
        await Promise.resolve();
        expect(kv.sets).toEqual([{ key: `pipeline:deck-revise:last:${DOC}`, opts: { EX: 60 } }]);
        const seen = await b.get(DOC);
        expect(seen.eventType).toBe('pipeline.deck.revise.completed');
        expect(seen.payload.revisionId).toBe('v3');
        expect(seen.envelope).toEqual({ seq: 7, eventId: 'e7' });
    });

    test('deckReviseDocumentOf reads the document out of the run id', () => {
        expect(deckReviseDocumentOf(`deck-revise:${DOC}`)).toBe(DOC);
        expect(deckReviseDocumentOf('deck-revise:')).toBeNull();
        expect(deckReviseDocumentOf('r1')).toBeNull();
        expect(deckReviseDocumentOf(undefined)).toBeNull();
    });
});

describe('PipelineService — replay on subscribe (NFR #29)', () => {
    test('a subscribe that lands mid-revise gets the latest phase right after its ack, marked replay', async () => {
        const store = new DeckReviseLastEventStore();
        const p = phase('phase', { phase: 'asking-model' });
        store.observe(p.eventType, p.payload, { seq: 3, sourceNodeId: 'n1', emittedAt: 't', eventId: 'e3' });
        const { service, framesFor } = make(store);

        await service.handleSubscribe('c1', { channel: CH });

        const frames = framesFor('c1');
        expect(frames.map((f) => f.action || f.type)).toEqual(['subscribed', 'pipeline:event']);
        expect(frames[1]).toMatchObject({
            type: 'pipeline:event',
            eventType: 'pipeline.deck.revise.phase',
            payload: { runId: `deck-revise:${DOC}`, phase: 'asking-model' },
            channel: CH,
            seq: 3,
            sourceNodeId: 'n1',
            emittedAt: 't',
            eventId: 'e3',
            replay: true,
        });
    });

    test('the end of a revise replays too, so a tab that missed `completed` clears at once', async () => {
        const store = new DeckReviseLastEventStore();
        const done = phase('completed', { revisionId: 'v2' });
        store.observe(done.eventType, done.payload);
        const { service, framesFor } = make(store);
        await service.handleSubscribe('c1', { channel: CH });
        expect(framesFor('c1')[1]).toMatchObject({ eventType: 'pipeline.deck.revise.completed', payload: { revisionId: 'v2' }, replay: true });
    });

    test('nothing to replay: only the ack; other run channels and the all-channel are untouched', async () => {
        const store = new DeckReviseLastEventStore();
        const { service, framesFor } = make(store);
        await service.handleSubscribe('c1', { channel: CH });
        await service.handleSubscribe('c1', { channel: 'pipeline:run:r1' });
        expect(framesFor('c1').filter((f) => f.type === 'pipeline:event')).toHaveLength(0);
    });

    test('not wired (no store): the subscribe behaves as before', async () => {
        const { service, framesFor } = make(null);
        await service.handleSubscribe('c1', { channel: CH });
        expect(framesFor('c1')).toHaveLength(1);
    });
});
