// NFR #28 — pipeline subscriptions are reference-counted per connection.
//
// The composed PipelineWsRouter keeps ONE subscription per (connection,
// channel) and one `unsubscribe` dropped it, so two hooks on one socket
// following the same run (usePipelineRunStatus + useDeckReviseStatus, or a
// list and a detail view) lost frames when either unmounted. The gateway now
// counts subscribes by the channel name asked for: a repeat is acked and
// counted, an unsubscribe reaches the router only for the last reference,
// and a disconnect clears everything.

'use strict';

const EventEmitter = require('events');
const PipelineService = require('../src/services/pipeline-service');

class MockMessageRouter {
    constructor() {
        this.sent = [];
        this.subs = [];
        this.unsubs = [];
    }
    async subscribeToChannel(clientId, channel) { this.subs.push({ clientId, channel }); }
    async unsubscribeFromChannel(clientId, channel) { this.unsubs.push({ clientId, channel }); }
    async sendToChannel() {}
    sendToClient(clientId, message) { this.sent.push({ clientId, message }); }
}

const quiet = { debug() {}, info() {}, warn() {}, error() {} };

function make() {
    const router = new MockMessageRouter();
    const service = new PipelineService(router, quiet, null, { eventSource: new EventEmitter() });
    const acks = (clientId, action) => router.sent.filter((s) => s.clientId === clientId && s.message.action === action);
    return { router, service, acks };
}

const CH = 'pipeline:run:r28';

describe('PipelineService — subscription reference counting (NFR #28)', () => {
    test('two subscribes + one unsubscribe: still subscribed and still delivered; the second unsubscribe stops it', async () => {
        const { router, service, acks } = make();
        await service.handleSubscribe('c1', { channel: CH });
        await service.handleSubscribe('c1', { channel: CH });

        expect(router.subs).toHaveLength(1);
        expect(acks('c1', 'subscribed')).toHaveLength(2);
        expect(acks('c1', 'subscribed')[1].message.refs).toBe(2);

        await service.handleUnsubscribe('c1', { channel: CH });
        expect(router.unsubs).toHaveLength(0);
        expect(acks('c1', 'unsubscribed')).toHaveLength(0);
        expect(service.clientChannels.get('c1').has(CH)).toBe(true);
        expect(Array.from(service.clientChannels.clientsSubscribedTo(CH))).toEqual(['c1']);

        await service.handleUnsubscribe('c1', { channel: CH });
        expect(router.unsubs).toEqual([{ clientId: 'c1', channel: CH }]);
        expect(acks('c1', 'unsubscribed')).toHaveLength(1);
        expect(service.clientChannels.get('c1')).toBeUndefined();
    });

    test('references are per connection: another socket on the same channel is independent', async () => {
        const { router, service } = make();
        await service.handleSubscribe('c1', { channel: CH });
        await service.handleSubscribe('c2', { channel: CH });
        await service.handleSubscribe('c2', { channel: CH });

        await service.handleUnsubscribe('c1', { channel: CH });
        expect(router.unsubs).toEqual([{ clientId: 'c1', channel: CH }]);
        expect(Array.from(service.clientChannels.clientsSubscribedTo(CH))).toEqual(['c2']);

        await service.handleUnsubscribe('c2', { channel: CH });
        expect(router.unsubs).toHaveLength(1);
        await service.handleUnsubscribe('c2', { channel: CH });
        expect(router.unsubs).toHaveLength(2);
    });

    test('a disconnect clears the count, so a reconnecting client id starts from zero', async () => {
        const { router, service } = make();
        await service.handleSubscribe('c1', { channel: CH });
        await service.handleSubscribe('c1', { channel: CH });
        await service.handleDisconnect('c1');
        expect(router.unsubs).toEqual([{ clientId: 'c1', channel: CH }]);
        expect(service._subRefs.has('c1')).toBe(false);

        await service.handleSubscribe('c1', { channel: CH });
        await service.handleUnsubscribe('c1', { channel: CH });
        expect(router.unsubs).toHaveLength(2);
    });

    test('an unsubscribe with no reference still reaches the router (old behaviour, idempotent)', async () => {
        const { router, service, acks } = make();
        await service.handleUnsubscribe('c1', { channel: CH });
        expect(router.unsubs).toEqual([{ clientId: 'c1', channel: CH }]);
        expect(acks('c1', 'unsubscribed')).toHaveLength(1);
    });

    test('a refused subscribe is not counted', async () => {
        const { router, service } = make();
        await service.handleSubscribe('c1', { channel: 'not-a-pipeline-channel' });
        expect(router.subs).toHaveLength(0);
        expect(service._subRefs.has('c1')).toBe(false);
    });
});
