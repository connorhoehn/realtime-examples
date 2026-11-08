// Security review 2026-11-07, package 17: `activity:broadcast` was one channel
// shared by every tenant, auto-subscribed on connect. The feed is now per
// tenant (`org:<orgId>:activity`) and an event's `detail` is capped at 4 KB.
//
// Built through the same factory server.ts uses, against a router that keeps
// real channel membership, so a frame reaches exactly the sockets subscribed
// to the channel it was sent on.

import { InMemoryActivityHistoryStore } from '@connorhoehn/realtime-modules/activity';
import { buildActivityService } from '../src/realtime-fanout/activity/build-activity-service';
import { activityFeedChannel, ACTIVITY_DETAIL_MAX_BYTES } from '../src/realtime-fanout/activity/activity-feed';

const quiet = { debug() {}, info() {}, warn() {}, error() {} };

function makeRouter(users: Record<string, any>) {
    const members = new Map<string, Set<string>>();
    const inbox = new Map<string, any[]>();
    const router = {
        sendToClient(clientId: string, msg: any) {
            if (!inbox.has(clientId)) inbox.set(clientId, []);
            inbox.get(clientId)!.push(msg);
        },
        async subscribeToChannel(clientId: string, channel: string) {
            if (!members.has(channel)) members.set(channel, new Set());
            members.get(channel)!.add(clientId);
            return true;
        },
        async unsubscribeFromChannel(clientId: string, channel: string) {
            members.get(channel)?.delete(clientId);
        },
        async sendToChannel(channel: string, msg: any) {
            for (const id of members.get(channel) ?? []) router.sendToClient(id, msg);
        },
        getClientData(clientId: string) {
            return users[clientId] ? { userContext: users[clientId] } : null;
        },
    };
    return { router, members, inbox };
}

const users = {
    alice: { userId: 'alice', orgId: 'tenant-a', channels: [], isAdmin: false },
    carol: { userId: 'carol', orgId: 'tenant-a', channels: [], isAdmin: false },
    bob: { userId: 'bob', orgId: 'tenant-b', channels: [], isAdmin: false },
};

function setup() {
    const { router, members, inbox } = makeRouter(users);
    const historyStore = new InMemoryActivityHistoryStore();
    const service = buildActivityService({ messageRouter: router, logger: quiet, historyStore, claimOnce: async () => true });
    return { service, router, members, inbox, historyStore };
}

const events = (inbox: Map<string, any[]>, id: string) => (inbox.get(id) ?? []).filter((m) => m.type === 'activity:event');

describe('activity feed per tenant', () => {
    const prevSkip = process.env.SKIP_AUTH;
    beforeEach(() => { delete process.env.SKIP_AUTH; });
    afterAll(() => { if (prevSkip === undefined) delete process.env.SKIP_AUTH; else process.env.SKIP_AUTH = prevSkip; });

    it('a tenant-B socket receives no activity frame from tenant A', async () => {
        const { service, inbox, members } = setup();
        for (const id of ['alice', 'carol', 'bob']) await service.onClientConnect(id);
        // the frontend still asks for the old name; it lands on the caller's own feed
        await service.handleAction('bob', 'subscribe', { channelId: 'activity:broadcast' });

        await service.handleAction('alice', 'publish', { event: { eventType: 'doc.created', detail: { docId: 'd-1' } } });

        expect(events(inbox, 'carol')).toHaveLength(1);
        expect(events(inbox, 'alice')).toHaveLength(1);
        expect(events(inbox, 'bob')).toHaveLength(0);
        expect(members.get('activity:broadcast')).toBeUndefined();
        expect([...members.get('org:tenant-a:activity')!]).toEqual(['alice', 'carol']);
        expect([...members.get('org:tenant-b:activity')!]).toEqual(['bob']);
    });

    it('history is the caller\'s tenant feed only', async () => {
        const { service, inbox } = setup();
        await service.handleAction('alice', 'publish', { event: { eventType: 'doc.created', detail: {} } });
        await new Promise((r) => setImmediate(r));
        await service.handleAction('bob', 'getHistory', { channelId: 'activity:broadcast', limit: 50 });
        await service.handleAction('carol', 'getHistory', { limit: 50 });
        const history = (id: string) => (inbox.get(id) ?? []).find((m) => m.action === 'history');
        expect(history('bob').events).toEqual([]);
        expect(history('carol').events.map((e: any) => e.eventType)).toEqual(['doc.created']);
        // another tenant's feed by name is refused
        await service.handleAction('bob', 'getHistory', { channelId: 'org:tenant-a:activity' });
        expect((inbox.get('bob') ?? []).filter((m) => m.action === 'history')).toHaveLength(1);
    });

    it('subscribing to another tenant\'s feed by name is refused', async () => {
        const { service, members } = setup();
        await service.handleAction('bob', 'subscribe', { channelId: 'org:tenant-a:activity' });
        expect(members.get('org:tenant-a:activity')).toBeUndefined();
    });

    it('detail over 4 KB is refused and never broadcast', async () => {
        const { service, inbox } = setup();
        await service.onClientConnect('carol');
        const big = { blob: 'x'.repeat(ACTIVITY_DETAIL_MAX_BYTES) };
        await service.handleAction('alice', 'publish', { event: { eventType: 'doc.created', detail: big } });
        expect(events(inbox, 'carol')).toHaveLength(0);
        expect((inbox.get('alice') ?? []).some((m) => m.type === 'error')).toBe(true);
    });

    it('org-less tokens get a personal feed under real auth, the shared dev feed under SKIP_AUTH', () => {
        expect(activityFeedChannel({ userId: 'u1', orgId: 'tenant-a' })).toBe('org:tenant-a:activity');
        expect(activityFeedChannel({ userId: 'u1', orgId: null })).toBe('activity:viewer:u1');
        expect(activityFeedChannel({ userId: 'u1', orgId: null }, { SKIP_AUTH: 'true', INSECURE_DEV_MODE: 'true' })).toBe('activity:broadcast');
        expect(activityFeedChannel({ userId: 'u1', orgId: null }, { SKIP_AUTH: 'true' })).toBe('activity:viewer:u1');
        expect(activityFeedChannel(null)).toBeNull();
    });
});
