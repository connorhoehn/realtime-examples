// test/room-service.test.ts
//
// Smoke tests for the W3 RoomService. Covers:
//
//   - `subscribe-index` triggers an initial snapshot send.
//   - `member-joined` fans out to per-room subscribers + sets a
//     pending occupancy delta.
//   - debounced `occupancy-delta` flushes after the configured
//     window and carries the per-room count + members preview.
//
// Wires a fake messageRouter (sync sendToClient) to capture envelopes;
// no Redis, no WS, no cross-node pubsub. RoomService is constructed
// with a short debounce window so the tests don't sleep for half a
// second per assertion.

'use strict';

import { RoomService } from '../src/realtime-fanout/room/RoomService';
import type { RoomMessageRouter } from '../src/realtime-fanout/room/types';

class NoopLogger {
    debug() {/* */}
    info() {/* */}
    warn() {/* */}
    error() {/* */}
}

interface Sent { clientId: string; message: any; }

function makeRouter(): RoomMessageRouter & { sent: Sent[] } {
    const sent: Sent[] = [];
    return {
        sent,
        sendToClient(clientId: string, message: any) {
            sent.push({ clientId, message });
            return true;
        },
    };
}

function wait(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('RoomService — W3 occupancy smoke', () => {
    let services: RoomService[] = [];
    afterEach(async () => {
        for (const svc of services) {
            await svc.dispose();
        }
        services = [];
    });
    function track(svc: RoomService): RoomService { services.push(svc); return svc; }

    test('subscribe-index sends an initial occupancy-delta snapshot', async () => {
        const router = makeRouter();
        const svc = track(new RoomService({ insecureAllowAll: true,
            messageRouter: router,
            logger: new NoopLogger(),
            config: { occupancyDebounceMs: 20 },
        }));

        // Seed one member so the initial snapshot is non-empty.
        await svc.handleMemberJoined('lounge', 'u-alice', 'client-alice', 'p-alice', 'Alice');

        await svc.handleAction('client-watcher', 'subscribe-index', null);

        const snapshots = router.sent.filter(
            (s) => s.clientId === 'client-watcher'
                && s.message?.type === 'room'
                && s.message?.action === 'occupancy-delta',
        );
        expect(snapshots.length).toBeGreaterThanOrEqual(1);
        const first = snapshots[0]!;
        expect(Array.isArray(first.message.data.deltas)).toBe(true);
        const lounge = first.message.data.deltas.find((d: any) => d.slug === 'lounge');
        expect(lounge).toBeTruthy();
        expect(lounge.count).toBe(1);
        expect(lounge.members[0]).toEqual({ userId: 'u-alice', displayName: 'Alice', participantId: 'p-alice' });
    });

    test('member-joined fans out to per-room subscribers', async () => {
        const router = makeRouter();
        const svc = track(new RoomService({ insecureAllowAll: true,
            messageRouter: router,
            logger: new NoopLogger(),
            config: { occupancyDebounceMs: 20 },
        }));

        // Two watchers subscribe to 'lounge'; one to a different room.
        await svc.handleAction('client-w1', 'subscribe', { slug: 'lounge' });
        await svc.handleAction('client-w2', 'subscribe', { slug: 'lounge' });
        await svc.handleAction('client-w3', 'subscribe', { slug: 'standup' });

        router.sent.length = 0;

        // Alice joins lounge.
        await svc.handleMemberJoined('lounge', 'u-alice', 'client-alice', 'p-alice', 'Alice');

        const joinedFrames = router.sent.filter(
            (s) => s.message?.type === 'room' && s.message?.action === 'member-joined',
        );
        // w1 + w2 (lounge subs) should each receive one; w3 (standup) should not.
        const recipients = new Set(joinedFrames.map((f) => f.clientId));
        expect(recipients.has('client-w1')).toBe(true);
        expect(recipients.has('client-w2')).toBe(true);
        expect(recipients.has('client-w3')).toBe(false);
        const sample = joinedFrames.find((f) => f.clientId === 'client-w1')!;
        expect(sample.message.data).toEqual({
            slug: 'lounge',
            userId: 'u-alice',
            displayName: 'Alice',
            participantId: 'p-alice',
        });
    });

    test('occupancy-delta debounces multiple joins into one frame per index subscriber', async () => {
        const router = makeRouter();
        const svc = track(new RoomService({ insecureAllowAll: true,
            messageRouter: router,
            logger: new NoopLogger(),
            config: { occupancyDebounceMs: 50 },
        }));

        await svc.handleAction('client-watcher', 'subscribe-index', null);
        // Drop the initial snapshot from the assertions.
        router.sent.length = 0;

        // Burst of three joins to two different rooms within the
        // debounce window.
        await svc.handleMemberJoined('lounge', 'u-alice', 'client-alice', 'p-alice', 'Alice');
        await svc.handleMemberJoined('lounge', 'u-bob', 'client-bob', 'p-bob', 'Bob');
        await svc.handleMemberJoined('standup', 'u-carol', 'client-carol', 'p-carol', 'Carol');

        // Before the debounce window fires — no occupancy-delta yet.
        const before = router.sent.filter((s) => s.message?.action === 'occupancy-delta');
        expect(before).toHaveLength(0);

        // Wait past the debounce window.
        await wait(80);

        const after = router.sent.filter(
            (s) => s.clientId === 'client-watcher'
                && s.message?.type === 'room'
                && s.message?.action === 'occupancy-delta',
        );
        expect(after).toHaveLength(1);
        const deltas = after[0]!.message.data.deltas as Array<{ slug: string; count: number; members: any[] }>;
        const lounge = deltas.find((d) => d.slug === 'lounge')!;
        const standup = deltas.find((d) => d.slug === 'standup')!;
        expect(lounge.count).toBe(2);
        expect(standup.count).toBe(1);
        const loungeUsers = lounge.members.map((m) => m.userId).sort();
        expect(loungeUsers).toEqual(['u-alice', 'u-bob']);
    });

    test('member-left fires after handleMemberLeft and counts decrement on the next debounce', async () => {
        const router = makeRouter();
        const svc = track(new RoomService({ insecureAllowAll: true,
            messageRouter: router,
            logger: new NoopLogger(),
            config: { occupancyDebounceMs: 30 },
        }));

        await svc.handleAction('client-watcher', 'subscribe-index', null);
        await svc.handleAction('client-w1', 'subscribe', { slug: 'lounge' });
        await svc.handleMemberJoined('lounge', 'u-alice', 'client-alice', 'p-alice', 'Alice');
        await wait(50);
        router.sent.length = 0;

        await svc.handleMemberLeft('lounge', 'u-alice', 'client-alice');

        // member-left frame goes to per-room subscriber synchronously.
        const leftFrames = router.sent.filter(
            (s) => s.clientId === 'client-w1'
                && s.message?.type === 'room'
                && s.message?.action === 'member-left',
        );
        expect(leftFrames).toHaveLength(1);
        expect(leftFrames[0]!.message.data).toEqual({ slug: 'lounge', userId: 'u-alice' });

        // Wait for the debounced occupancy-delta — it should reflect count=0.
        await wait(60);
        const delta = router.sent.filter(
            (s) => s.clientId === 'client-watcher'
                && s.message?.type === 'room'
                && s.message?.action === 'occupancy-delta',
        );
        expect(delta).toHaveLength(1);
        const lounge = (delta[0]!.message.data.deltas as Array<{ slug: string; count: number }>).find((d) => d.slug === 'lounge')!;
        expect(lounge.count).toBe(0);
    });

    test('unknown action emits an error frame and does not crash', async () => {
        const router = makeRouter();
        const svc = track(new RoomService({ insecureAllowAll: true,
            messageRouter: router,
            logger: new NoopLogger(),
        }));

        await svc.handleAction('client-x', 'bogus-action', null);
        const errs = router.sent.filter((s) => s.message?.type === 'error' && s.message?.service === 'room');
        expect(errs).toHaveLength(1);
        expect(errs[0]!.message.message).toMatch(/Unknown room action/);
    });

    test('subscribe without slug emits an error', async () => {
        const router = makeRouter();
        const svc = track(new RoomService({ insecureAllowAll: true,
            messageRouter: router,
            logger: new NoopLogger(),
        }));

        await svc.handleAction('client-x', 'subscribe', { });
        const errs = router.sent.filter((s) => s.message?.type === 'error' && s.message?.service === 'room');
        expect(errs.length).toBeGreaterThanOrEqual(1);
        expect(errs[0]!.message.message).toMatch(/slug is required/);
    });

    test('handleDisconnect emits member-left for every room the client was in', async () => {
        const router = makeRouter();
        const svc = track(new RoomService({ insecureAllowAll: true,
            messageRouter: router,
            logger: new NoopLogger(),
            config: { occupancyDebounceMs: 20 },
        }));

        await svc.handleAction('client-w1', 'subscribe', { slug: 'lounge' });
        await svc.handleAction('client-w1', 'subscribe', { slug: 'standup' });
        await svc.handleMemberJoined('lounge', 'u-alice', 'client-alice', 'p-alice', 'Alice');
        await svc.handleMemberJoined('standup', 'u-alice', 'client-alice', 'p-alice', 'Alice');
        router.sent.length = 0;

        await svc.handleDisconnect('client-alice');

        const leftSlugs = router.sent
            .filter((s) => s.clientId === 'client-w1' && s.message?.action === 'member-left')
            .map((s) => s.message.data.slug)
            .sort();
        expect(leftSlugs).toEqual(['lounge', 'standup']);
    });

    test('repeated handleMemberJoined for the same (slug, clientId) does not duplicate member-joined', async () => {
        const router = makeRouter();
        const svc = track(new RoomService({ insecureAllowAll: true,
            messageRouter: router,
            logger: new NoopLogger(),
            config: { occupancyDebounceMs: 30 },
        }));

        await svc.handleAction('client-w1', 'subscribe', { slug: 'lounge' });
        router.sent.length = 0;

        await svc.handleMemberJoined('lounge', 'u-alice', 'client-alice', 'p-alice', 'Alice');
        await svc.handleMemberJoined('lounge', 'u-alice', 'client-alice', 'p-alice', 'Alice');
        await svc.handleMemberJoined('lounge', 'u-alice', 'client-alice', 'p-alice', 'Alice (updated)');

        const joined = router.sent.filter(
            (s) => s.clientId === 'client-w1' && s.message?.action === 'member-joined',
        );
        expect(joined).toHaveLength(1);
    });
});
