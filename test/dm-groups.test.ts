// test/dm-groups.test.ts
//
// Hashed group DMs (`chat:dmg:<hash>`) after realtime-modules 0.146.0: the
// chat and call services refuse them unless resolveDmGroupMembers names the
// members. The gateway records the list when the group is created
// (DmGroupDirectory.create, POST /api/chat/dm-groups) and answers the
// resolver from it. A member joins; a non-member is refused.

import { EventEmitter } from 'events';
import {
    DmGroupDirectory,
    DmGroupError,
    type DmGroupStore,
    dmGroupHashOf,
    membersMatchDmGroup,
} from '../src/realtime-fanout/chat/dm-groups';
import { CallService } from '../src/realtime-fanout/call/CallService';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const MessageRouter = require('../src/core/message-router');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { ChatService } = require('@connorhoehn/realtime-modules/chat');

const quiet = { debug() {}, info() {}, warn() {}, error() {} };

// Long ids so six people overflow the 100-character member-addressed name.
const MEMBERS = ['alice', 'bob', 'carol', 'dave', 'erin', 'frank'].map((n) => `${n}-0123456789abcdef`);
const OUTSIDER = 'mallory-0123456789abcdef';

/** chat-conversations rows as a map: channel -> userId -> peers. */
class MemoryStore implements DmGroupStore {
    rows = new Map<string, Map<string, string[]>>();
    async saveMembers(channel: string, members: string[]): Promise<void> {
        const byUser = this.rows.get(channel) ?? new Map<string, string[]>();
        for (const m of members) byUser.set(m, members.slice());
        this.rows.set(channel, byUser);
    }
    async peersFor(channel: string): Promise<string[][]> {
        return Array.from(this.rows.get(channel)?.values() ?? []);
    }
    async channelsForUser(userId: string): Promise<Array<{ channel: string; peers: string[] }>> {
        const out: Array<{ channel: string; peers: string[] }> = [];
        for (const [channel, byUser] of this.rows) {
            const peers = byUser.get(userId);
            if (peers) out.push({ channel, peers });
        }
        return out;
    }
}

function makeNodeManager() {
    const channelToClients = new Map<string, Set<string>>();
    return {
        nodeId: 'node-test',
        channelToClients,
        registerClient: jest.fn(),
        unregisterClient: jest.fn().mockResolvedValue(undefined),
        subscribeClientToChannel: jest.fn(async (clientId: string, channel: string) => {
            if (!channelToClients.has(channel)) channelToClients.set(channel, new Set());
            channelToClients.get(channel)!.add(clientId);
        }),
        unsubscribeClientFromChannel: jest.fn(async (clientId: string, channel: string) => {
            channelToClients.get(channel)?.delete(clientId);
        }),
        getClientsForChannel: jest.fn((channel: string) => channelToClients.get(channel) || new Set()),
        getNodesForChannel: jest.fn().mockResolvedValue(['node-test']),
        getClientNode: jest.fn().mockResolvedValue(null),
        removeClientFromAllChannels: jest.fn(),
    };
}

function makeRedis() {
    const ee: any = new EventEmitter();
    ee.subscribe = jest.fn().mockResolvedValue(undefined);
    ee.unsubscribe = jest.fn().mockResolvedValue(undefined);
    ee.publish = jest.fn().mockResolvedValue(1);
    return ee;
}

function makeChatStack(directory: DmGroupDirectory) {
    const router = new MessageRouter(makeNodeManager(), makeRedis(), makeRedis(), quiet);
    router.redisAvailable = false;
    const chat = new ChatService({
        messageRouter: router,
        logger: quiet,
        resolveDmGroupMembers: (channel: string) => directory.resolve(channel),
    });
    const frames = new Map<string, any[]>();
    const connect = (clientId: string, userId: string) => {
        const sent: any[] = [];
        frames.set(clientId, sent);
        const ws = { readyState: 1, send: (data: string) => sent.push(JSON.parse(data)) };
        router.registerLocalClient(clientId, ws, { userContext: { userId, isAdmin: true, channels: [] } });
    };
    return { router, chat, frames, connect };
}

const flush = () => new Promise((r) => setImmediate(r));

describe('DmGroupDirectory', () => {
    test('creating a group with too many people for the member-addressed name records it', async () => {
        const store = new MemoryStore();
        const dir = new DmGroupDirectory({ store });
        const created = await dir.create(MEMBERS[0], MEMBERS.slice(1));
        expect(created.channel).toMatch(/^chat:dmg:[0-9a-f]{24}$/);
        expect(created.stored).toBe(true);
        expect(created.members).toEqual([...MEMBERS].sort());
        expect(dir.resolve(created.channel)).toEqual([...MEMBERS].sort());
        // The call lobby of the same group resolves to the same people.
        expect(dir.resolve(`dmg:${dmGroupHashOf(created.channel)}`)).toEqual([...MEMBERS].sort());
        // Every member has a row whose peers are the group.
        expect((await store.peersFor(created.channel)).length).toBe(MEMBERS.length);
    });

    test('the creator is always a member, and a two-person DM stores nothing', async () => {
        const store = new MemoryStore();
        const dir = new DmGroupDirectory({ store });
        const small = await dir.create('a', ['b']);
        expect(small).toEqual({ channel: 'chat:dm:a:b', members: ['a', 'b'], stored: false });
        expect(store.rows.size).toBe(0);
        const big = await dir.create(OUTSIDER, MEMBERS);
        expect(big.members).toContain(OUTSIDER);
    });

    test('a member list only counts when it hashes to the channel', async () => {
        const dir = new DmGroupDirectory({ store: new MemoryStore() });
        const { channel } = await dir.create(MEMBERS[0], MEMBERS.slice(1));
        expect(membersMatchDmGroup(channel, MEMBERS)).toBe(true);
        expect(membersMatchDmGroup(channel, [...MEMBERS, OUTSIDER])).toBe(false);
        expect(membersMatchDmGroup(channel, [OUTSIDER])).toBe(false);
        expect(dir.remember(channel, [...MEMBERS.slice(1), OUTSIDER])).toBe(false);
        expect(dir.resolve(channel)).not.toContain(OUTSIDER);
    });

    test('a restarted replica reads the members back; a forged row is ignored', async () => {
        const store = new MemoryStore();
        const { channel } = await new DmGroupDirectory({ store }).create(MEMBERS[0], MEMBERS.slice(1));
        // Someone pins the thread: their row says peers = [themselves].
        store.rows.get(channel)!.set(OUTSIDER, [OUTSIDER]);
        const fresh = new DmGroupDirectory({ store });
        expect(fresh.resolve(channel)).toBeNull(); // unknown: refused, read started
        await flush();
        expect(await fresh.members(channel)).toEqual([...MEMBERS].sort());
        expect(fresh.resolve(channel)).toEqual([...MEMBERS].sort());
    });

    test('a group that pre-dates the change (no stored list) stays refused', async () => {
        const dir = new DmGroupDirectory({ store: new MemoryStore() });
        const hash = 'a'.repeat(24);
        expect(dir.resolve(`chat:dmg:${hash}`)).toBeNull();
        expect(await dir.members(`chat:dmg:${hash}`)).toBeNull();
    });

    test('warmForUser learns the groups a connecting user is in', async () => {
        const store = new MemoryStore();
        const { channel } = await new DmGroupDirectory({ store }).create(MEMBERS[0], MEMBERS.slice(1));
        const fresh = new DmGroupDirectory({ store });
        expect(await fresh.warmForUser(MEMBERS[2])).toBe(1);
        expect(fresh.resolve(channel)).toEqual([...MEMBERS].sort());
    });

    test('a create on one replica is announced to the others', async () => {
        const handlers = new Map<string, Array<(p: string) => void>>();
        const pubSub = {
            publish: (topic: string, payload: string) => { for (const h of handlers.get(topic) ?? []) h(payload); },
            subscribe: (topic: string, h: (p: string) => void) => {
                handlers.set(topic, [...(handlers.get(topic) ?? []), h]);
                return () => {};
            },
        };
        const store = new MemoryStore();
        const a = new DmGroupDirectory({ store, pubSub });
        const b = new DmGroupDirectory({ store: null, pubSub });
        const { channel } = await a.create(MEMBERS[0], MEMBERS.slice(1));
        expect(b.resolve(channel)).toEqual([...MEMBERS].sort());
    });

    test('bad input is a 400', async () => {
        const dir = new DmGroupDirectory({ store: new MemoryStore() });
        await expect(dir.create('a', 'b' as any)).rejects.toBeInstanceOf(DmGroupError);
        await expect(dir.create('a', [])).rejects.toMatchObject({ statusCode: 400 });
        await expect(dir.create('a', ['b:c'])).rejects.toMatchObject({ statusCode: 400 });
    });
});

describe('ChatService on a hashed group DM', () => {
    test('a member joins; a non-member is refused with CHAT_DM_FORBIDDEN', async () => {
        const dir = new DmGroupDirectory({ store: new MemoryStore() });
        const { channel } = await dir.create(MEMBERS[0], MEMBERS.slice(1));
        const { chat, frames, connect } = makeChatStack(dir);
        connect('c-member', MEMBERS[3]);
        connect('c-outsider', OUTSIDER);

        await chat.handleAction('c-member', 'join', { channel });
        await chat.handleAction('c-outsider', 'join', { channel });

        expect(frames.get('c-member')!.some((f) => f.type === 'chat' && f.action === 'joined' && f.channel === channel)).toBe(true);
        expect(frames.get('c-member')!.some((f) => f.type === 'error')).toBe(false);
        const refused = frames.get('c-outsider')!;
        expect(refused.some((f) => f.type === 'chat' && f.action === 'joined')).toBe(false);
        expect(refused.some((f) => f.type === 'error' && JSON.stringify(f).includes('CHAT_DM_FORBIDDEN'))).toBe(true);
    });

    test('without a recorded list even a member is refused (fail closed)', async () => {
        const dir = new DmGroupDirectory({ store: new MemoryStore() });
        const { chat, frames, connect } = makeChatStack(dir);
        connect('c-member', MEMBERS[0]);
        const channel = `chat:dmg:${'b'.repeat(24)}`;
        await chat.handleAction('c-member', 'join', { channel });
        expect(frames.get('c-member')!.some((f) => f.type === 'chat' && f.action === 'joined')).toBe(false);
    });
});

describe('CallService on a hashed group DM lobby', () => {
    test('status answers a member and refuses a non-member', async () => {
        const dir = new DmGroupDirectory({ store: new MemoryStore() });
        const { channel } = await dir.create(MEMBERS[0], MEMBERS.slice(1));
        const lobby = `dmg:${dmGroupHashOf(channel)}`;
        const users: Record<string, string> = { 'c-member': MEMBERS[1], 'c-outsider': OUTSIDER };
        const sent: Array<{ clientId: string; message: any }> = [];
        const router: any = {
            sendToClient: (clientId: string, message: any) => { sent.push({ clientId, message }); return true; },
            broadcastToAll: () => undefined,
            getUserIdForClient: (clientId: string) => users[clientId] ?? null,
            getClientsByUserId: () => [],
            getClientData: (clientId: string) => ({ userContext: { userId: users[clientId] } }),
        };
        const svc = new CallService({ insecureAllowAll: true,
            messageRouter: router,
            logger: quiet,
            config: { resolveDmGroupMembers: (l: string) => dir.resolve(l) },
        });
        try {
            await svc.handleCallEvent('c-member', 'status', { lobbyName: lobby } as any);
            await svc.handleCallEvent('c-outsider', 'status', { lobbyName: lobby } as any);
            const toMember = sent.filter((s) => s.clientId === 'c-member').map((s) => s.message);
            const toOutsider = sent.filter((s) => s.clientId === 'c-outsider').map((s) => s.message);
            expect(toMember.some((m) => m.type === 'error')).toBe(false);
            expect(toMember.some((m) => m.action === 'active-call')).toBe(true);
            expect(toOutsider.some((m) => m.type === 'error' && JSON.stringify(m).includes('not-a-member'))).toBe(true);
        } finally {
            await svc.dispose();
        }
    });
});
