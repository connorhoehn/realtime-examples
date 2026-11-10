// Covers the room-bridge participantId guard added at CallService.ts:706-735
// in commit aea549b. Before the guard, a participant-state envelope missing
// `participantId` would call handleMemberJoined with an empty string —
// silently corrupting RoomService's occupancy index. The guard now logs +
// skips the handleMemberJoined call. user-status='left' still propagates
// regardless (it doesn't index by participantId).

'use strict';

import { CallService } from '../../../src/realtime-fanout/call/CallService';
import type { CallMessageRouter } from '../../../src/realtime-fanout/call/types';

class CapturingLogger {
    public readonly warns: string[] = [];
    public readonly infos: string[] = [];
    debug(): void { /* noop */ }
    info(msg: string): void { this.infos.push(msg); }
    warn(msg: string): void { this.warns.push(msg); }
    error(): void { /* noop */ }
}

function makeRouter(): CallMessageRouter {
    return {
        getClientsByUserId: () => [],
        sendToClient: () => true,
        broadcastToAll: () => undefined,
        // realtime-modules 0.146: the room bridge records the socket's user,
        // never the frame's callerId.
        getUserIdForClient: (clientId: string) => ({ 'client-alice': 'u-alice', 'client-d': 'u-d' } as Record<string, string>)[clientId] ?? null,
    } as CallMessageRouter;
}

function makeBridge() {
    const joined: Array<{ slug: string; userId: string; clientId: string; pid: string; name: string }> = [];
    const left: Array<{ slug: string; userId: string; clientId: string }> = [];
    return {
        joined,
        left,
        bridge: {
            handleMemberJoined: (slug: string, userId: string, clientId: string, participantId: string, displayName: string) => {
                joined.push({ slug, userId, clientId, pid: participantId, name: displayName });
            },
            handleMemberLeft: (slug: string, userId: string, clientId: string) => {
                left.push({ slug, userId, clientId });
            },
        },
    };
}

describe('CallService → roomBridge participantId guard', () => {
    const services: CallService[] = [];
    afterEach(async () => {
        for (const svc of services) await svc.dispose();
        services.length = 0;
    });

    test('participant-state on room:<slug> WITH participantId calls handleMemberJoined', async () => {
        const svc = new CallService({ insecureAllowAll: true, messageRouter: makeRouter(), logger: new CapturingLogger() });
        services.push(svc);
        const { joined, left, bridge } = makeBridge();
        svc.setRoomBridge(bridge);

        await svc.handleAction('client-alice', 'participant-state', {
            participantId: 'p-alice',
            callId: 'c-1',
            callerId: 'u-alice',
            lobbyName: 'room:lounge',
            displayName: 'Alice',
        } as any);

        expect(joined).toEqual([
            { slug: 'lounge', userId: 'u-alice', clientId: 'client-alice', pid: 'p-alice', name: 'Alice' },
        ]);
        expect(left).toEqual([]);
    });

    test('participant-state on room:<slug> WITHOUT participantId skips handleMemberJoined + logs warn', async () => {
        const logger = new CapturingLogger();
        const svc = new CallService({ insecureAllowAll: true, messageRouter: makeRouter(), logger });
        services.push(svc);
        const { joined, bridge } = makeBridge();
        svc.setRoomBridge(bridge);

        await svc.handleAction('client-bob', 'participant-state', {
            callId: 'c-2',
            callerId: 'u-bob',
            lobbyName: 'room:lounge',
            displayName: 'Bob',
            // participantId intentionally omitted — pre-guard this corrupted
            // occupancy by indexing 'u-bob' under participantId=''.
        } as any);

        expect(joined).toEqual([]);
        expect(logger.warns.some(m => m.includes('missing participantId'))).toBe(true);
    });

    test('participant-state on non-room lobby (global-hangout) does not call bridge', async () => {
        const svc = new CallService({ insecureAllowAll: true, messageRouter: makeRouter(), logger: new CapturingLogger() });
        services.push(svc);
        const { joined, left, bridge } = makeBridge();
        svc.setRoomBridge(bridge);

        await svc.handleAction('client-c', 'participant-state', {
            participantId: 'p-c',
            callId: 'c-3',
            callerId: 'u-c',
            lobbyName: 'global-hangout',
            displayName: 'C',
        } as any);

        expect(joined).toEqual([]);
        expect(left).toEqual([]);
    });

    test('user-status status="left" on room:<slug> calls handleMemberLeft after prior join', async () => {
        const svc = new CallService({ insecureAllowAll: true, messageRouter: makeRouter(), logger: new CapturingLogger() });
        services.push(svc);
        const { joined, left, bridge } = makeBridge();
        svc.setRoomBridge(bridge);

        // Seed a join so the dedup set has the (slug|clientId) entry.
        await svc.handleAction('client-d', 'participant-state', {
            participantId: 'p-d',
            callId: 'c-4',
            callerId: 'u-d',
            lobbyName: 'room:lounge',
            displayName: 'D',
        } as any);

        expect(joined).toHaveLength(1);

        // Now the leave envelope.
        await svc.handleAction('client-d', 'user-status', {
            callerId: 'u-d',
            lobbyName: 'room:lounge',
            status: 'left',
        } as any);

        expect(left).toEqual([
            { slug: 'lounge', userId: 'u-d', clientId: 'client-d' },
        ]);
    });

    test('repeat participant-state for the same (slug|clientId) is deduped — bridge called once', async () => {
        const svc = new CallService({ insecureAllowAll: true, messageRouter: makeRouter(), logger: new CapturingLogger() });
        services.push(svc);
        const { joined, bridge } = makeBridge();
        svc.setRoomBridge(bridge);

        const env = {
            participantId: 'p-e',
            callId: 'c-5',
            callerId: 'u-e',
            lobbyName: 'room:standup',
            displayName: 'E',
        };

        await svc.handleAction('client-e', 'participant-state', env as any);
        await svc.handleAction('client-e', 'participant-state', env as any);
        await svc.handleAction('client-e', 'participant-state', env as any);

        expect(joined).toHaveLength(1);
    });
});
