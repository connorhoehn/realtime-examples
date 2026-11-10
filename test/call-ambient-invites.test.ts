// test/call-ambient-invites.test.ts
//
// realtime-modules 0.146.0 refuses every untargeted ("ambient") invite. The
// gateway opts back in for the shared hangout lobby only (`global-hangout`,
// CALL_AMBIENT_INVITE_LOBBIES); every other lobby keeps the library's
// `untargeted-invite` refusal.

import {
    CallService,
    DEFAULT_AMBIENT_INVITE_LOBBIES,
    ambientInviteLobbiesFromEnv,
} from '../src/realtime-fanout/call/CallService';

const quiet = { debug() {}, info() {}, warn() {}, error() {} };

function makeRouter() {
    const sent: Array<{ clientId: string; message: any }> = [];
    const broadcasts: any[] = [];
    const users: Record<string, string> = { 'c-hank': 'u-hank', 'c-carol': 'u-carol' };
    const router: any = {
        sent,
        broadcasts,
        sendToClient(clientId: string, message: any) { sent.push({ clientId, message }); return true; },
        broadcastToAll(message: any) { broadcasts.push(message); return undefined; },
        getUserIdForClient: (clientId: string) => users[clientId] ?? null,
        getClientsByUserId: () => [],
        getClientData: (clientId: string) => (users[clientId] ? { userContext: { userId: users[clientId] } } : null),
    };
    return router;
}

describe('ambient (untargeted) invites', () => {
    const services: any[] = [];
    afterEach(async () => {
        while (services.length) await services.pop().dispose();
    });
    function make(router: any, lobbies: string[] | undefined = DEFAULT_AMBIENT_INVITE_LOBBIES) {
        const svc = new CallService({ insecureAllowAll: true, messageRouter: router, logger: quiet, ambientInviteLobbies: lobbies });
        services.push(svc);
        return svc;
    }
    const refusals = (router: any) => router.sent
        .filter((s: any) => s.message?.type === 'error' && s.message?.code === 'untargeted-invite');

    test('the global hangout rings everyone', async () => {
        const router = makeRouter();
        const svc = make(router);
        await svc.handleCallEvent('c-hank', 'invite', { callId: 'g1', lobbyName: 'global-hangout' } as any);
        expect(refusals(router)).toHaveLength(0);
        expect(router.broadcasts.some((m: any) => m.type === 'call' && m.action === 'invite')).toBe(true);
    });

    test('nested invite envelopes are judged the same way', async () => {
        const router = makeRouter();
        const svc = make(router);
        await svc.handleCallEvent('c-hank', 'invite', { data: { callId: 'g2', lobbyName: 'global-hangout' } } as any);
        expect(refusals(router)).toHaveLength(0);
        expect(router.broadcasts.length).toBeGreaterThan(0);
    });

    test.each([
        ['an ad-hoc lobby', 'team-standup'],
        ['a room walk-in', 'room:design'],
        ['a DM lobby', 'dm:u-carol:u-hank'],
        ['a tenant-prefixed hangout name', 'acme:global-hangout'],
    ])('%s stays refused', async (_label, lobbyName) => {
        const router = makeRouter();
        const svc = make(router);
        await svc.handleCallEvent('c-hank', 'invite', { callId: 'x1', lobbyName } as any);
        const refused = refusals(router);
        expect(refused).toHaveLength(1);
        expect(refused[0].clientId).toBe('c-hank');
        expect(refused[0].message).toMatchObject({ action: 'invite', callId: 'x1', lobbyName });
        expect(router.broadcasts).toHaveLength(0);
    });

    test('a targeted invite anywhere is unaffected', async () => {
        const router = makeRouter();
        const svc = make(router);
        await svc.handleCallEvent('c-hank', 'invite', { callId: 't1', lobbyName: 'dm:u-carol:u-hank', targetUserIds: ['u-carol'] } as any);
        expect(refusals(router)).toHaveLength(0);
    });

    test('without the opt-in the library refuses the hangout too', async () => {
        const router = makeRouter();
        const svc = make(router, []);
        await svc.handleCallEvent('c-hank', 'invite', { callId: 'g3', lobbyName: 'global-hangout' } as any);
        expect(refusals(router)).toHaveLength(1);
        expect(router.broadcasts).toHaveLength(0);
    });

    test('CALL_AMBIENT_INVITE_LOBBIES: unset is the hangout, "" is none, a list is that list', () => {
        expect(ambientInviteLobbiesFromEnv({})).toEqual(['global-hangout']);
        expect(ambientInviteLobbiesFromEnv({ CALL_AMBIENT_INVITE_LOBBIES: '' })).toEqual([]);
        expect(ambientInviteLobbiesFromEnv({ CALL_AMBIENT_INVITE_LOBBIES: 'global-hangout, lobby-b' })).toEqual(['global-hangout', 'lobby-b']);
    });
});
