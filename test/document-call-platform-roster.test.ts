// test/document-call-platform-roster.test.ts
//
// A tab closed without Leave (lane E, 2026-09-25): the platform-api session
// stayed `active` ~5+ min and the document head offered "Join · 1" into an
// empty call. The gateway sees the socket drop; after RM's rejoin grace the
// person leaves PA's roster, and an empty call ends in PA — once, from the
// replica that saw it, whichever replica the socket was on.

'use strict';

import { CallService } from '../src/realtime-fanout/call/CallService';
import { InMemoryDocumentCallMetaStore } from '../src/realtime-fanout/call/CallStateStore';
import { makePlatformDocumentCallReporter } from '../src/realtime-fanout/call/documentCallWiring';

const quiet = { debug() {}, info() {}, warn() {}, error() {} };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** One cluster: which node each client is on; sends go to a shared inbox. */
function cluster(placement: Record<string, { node: string; user: string }>) {
    const sent: Array<{ clientId: string; message: any }> = [];
    const connected = new Set(Object.keys(placement));
    const router = (_node: string) => ({
        sendToClient(clientId: string, message: any) { if (connected.has(clientId)) sent.push({ clientId, message }); return true; },
        broadcastToAll() { return undefined; },
        getClientsByUserId(userIds: string[], exclude?: string) {
            return Object.entries(placement)
                .filter(([c, p]) => connected.has(c) && userIds.includes(p.user) && c !== exclude)
                .map(([clientId, p]) => ({ clientId, userId: p.user }));
        },
        getUserIdForClient(clientId: string) { return placement[clientId]?.user ?? null; },
    });
    return { sent, connected, router };
}

function reporter() {
    const calls: Array<[string, ...string[]]> = [];
    return {
        calls,
        left: async (l: string, s: string, u: string) => { calls.push(['left', l, s, u]); },
        ended: async (l: string, s: string, r: string) => { calls.push(['ended', l, s, r]); },
    };
}

const invite = {
    callId: 'sess-1', lobbyName: 'doc-auth', callerId: 'u-connor', targetUserIds: ['u-alice'],
    kind: 'document-review', documentId: 'doc-auth', title: 'Review', documentIds: ['doc-auth'], media: 'video',
};

describe('document call → platform-api roster', () => {
    const services: any[] = [];
    afterEach(async () => { for (const s of services.splice(0)) await s.dispose?.(); });

    it('a person whose tab closed leaves PA after the grace; the last one out ends the call there', async () => {
        const c = cluster({ 'c-connor': { node: 'a', user: 'u-connor' }, 'c-alice': { node: 'a', user: 'u-alice' } });
        const rep = reporter();
        const svc: any = new CallService({ insecureAllowAll: true, messageRouter: c.router('a') as any, logger: quiet as any, metaStore: new InMemoryDocumentCallMetaStore(), rejoinGraceMs: 30, platformReporter: rep });
        services.push(svc);
        await svc.handleCallEvent('c-connor', 'invite', invite);
        await svc.handleCallEvent('c-alice', 'accepted', { callId: 'sess-1', lobbyName: 'doc-auth', callerId: 'u-alice', targetUserIds: ['u-connor'] });

        c.connected.delete('c-alice');
        await svc.handleDisconnect('c-alice');
        expect(rep.calls).toEqual([]); // still inside the grace: reconnecting, not gone
        await wait(80);
        expect(rep.calls).toEqual([['left', 'doc-auth', 'sess-1', 'u-alice']]);

        c.connected.delete('c-connor');
        await svc.handleDisconnect('c-connor');
        await wait(80);
        expect(rep.calls).toContainEqual(['ended', 'doc-auth', 'sess-1', 'rejoin-grace-expired']);
        expect(rep.calls.filter((x) => x[0] === 'ended')).toHaveLength(1);
        expect(await svc.metaStore.get('sess-1')).toBeNull();
    });

    it('a person who comes back inside the grace is not reported', async () => {
        const c = cluster({ 'c-connor': { node: 'a', user: 'u-connor' }, 'c-alice': { node: 'a', user: 'u-alice' }, 'c-alice-2': { node: 'a', user: 'u-alice' } });
        const rep = reporter();
        const svc: any = new CallService({ insecureAllowAll: true, messageRouter: c.router('a') as any, logger: quiet as any, metaStore: new InMemoryDocumentCallMetaStore(), rejoinGraceMs: 40, platformReporter: rep });
        services.push(svc);
        await svc.handleCallEvent('c-connor', 'invite', invite);
        await svc.handleCallEvent('c-alice', 'accepted', { callId: 'sess-1', lobbyName: 'doc-auth', callerId: 'u-alice', targetUserIds: ['u-connor'] });
        c.connected.delete('c-alice');
        await svc.handleDisconnect('c-alice');
        await svc.handleCallEvent('c-alice-2', 'accepted', { callId: 'sess-1', lobbyName: 'doc-auth', callerId: 'u-alice', targetUserIds: ['u-connor'] });
        await wait(90);
        expect(rep.calls).toEqual([]);
    });

    it('two replicas: whichever node the last socket was on ends the call in PA exactly once', async () => {
        const c = cluster({ 'c-connor': { node: 'a', user: 'u-connor' }, 'c-alice': { node: 'b', user: 'u-alice' } });
        const meta = new InMemoryDocumentCallMetaStore();
        const repA = reporter(); const repB = reporter();
        const a: any = new CallService({ insecureAllowAll: true, messageRouter: c.router('a') as any, logger: quiet as any, metaStore: meta, rejoinGraceMs: 30, platformReporter: repA });
        const b: any = new CallService({ insecureAllowAll: true, messageRouter: c.router('b') as any, logger: quiet as any, metaStore: meta, rejoinGraceMs: 30, platformReporter: repB });
        services.push(a, b);
        await a.handleCallEvent('c-connor', 'invite', invite);
        await b.handleCallEvent('c-alice', 'accepted', { callId: 'sess-1', lobbyName: 'doc-auth', callerId: 'u-alice', targetUserIds: ['u-connor'] });

        // Both tabs close, the host's first (on A), then alice's (on B).
        c.connected.delete('c-connor'); await a.handleDisconnect('c-connor');
        c.connected.delete('c-alice'); await b.handleDisconnect('c-alice');
        await wait(100);
        const ended = [...repA.calls, ...repB.calls].filter((x) => x[0] === 'ended');
        expect(ended).toHaveLength(1);
        expect(ended[0]!.slice(1)).toEqual(['doc-auth', 'sess-1', 'rejoin-grace-expired']);
        expect(await meta.get('sess-1')).toBeNull();
    });
});

describe('makePlatformDocumentCallReporter', () => {
    it('signs and posts to the internal routes, and retries once on a 5xx', async () => {
        const fetchImpl = jest.fn()
            .mockResolvedValueOnce({ ok: false, status: 503 })
            .mockResolvedValueOnce({ ok: true, status: 200 })
            .mockResolvedValueOnce({ ok: true, status: 200 });
        const rep = makePlatformDocumentCallReporter({ baseUrl: 'http://pa:3001/', secret: 's3cret', fetchImpl: fetchImpl as any });
        await rep.ended('doc-auth', 'sess-1', 'rejoin-grace-expired');
        await rep.left('doc-auth', 'sess-1', 'u-alice');
        expect(fetchImpl.mock.calls.map((c) => c[0])).toEqual([
            'http://pa:3001/internal/video-sessions/end', 'http://pa:3001/internal/video-sessions/end', 'http://pa:3001/internal/video-sessions/leave',
        ]);
        const init = fetchImpl.mock.calls[2][1];
        expect(JSON.parse(init.body)).toEqual({ lobbyName: 'doc-auth', sessionId: 'sess-1', userId: 'u-alice' });
        expect(Object.keys(init.headers).some((h) => /service/i.test(h))).toBe(true);
    });
});
