// NFR #45: two gateway pods' presence registries converge over (fake) Redis.
import { EntityRegistryFactory } from 'distributed-core';
import { startPresenceRegistrySync } from '../../src/cluster/presence-registry-sync';

/** An in-memory Redis: every client created from one bus sees every publish. */
function fakeRedisBus() {
    const subscribers = new Map<string, Set<(message: string, channel: string) => void>>();
    let published = 0;
    const createClient = () => ({
        isOpen: true,
        async connect() {},
        async publish(channel: string, message: string) {
            published += 1;
            for (const fn of subscribers.get(channel) ?? []) setImmediate(() => fn(message, channel));
            return 1;
        },
        async subscribe(channel: string, listener: (message: string, channel: string) => void) {
            if (!subscribers.has(channel)) subscribers.set(channel, new Set());
            subscribers.get(channel)!.add(listener);
        },
        async unsubscribe() {},
        async quit() {},
        on() { return this; },
    });
    return { createClient, get published() { return published; } };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

describe('presence registry sync across pods', () => {
    it('an entry written on pod B is readable on pod A, updates and deletes follow, and nothing echoes', async () => {
        const bus = fakeRedisBus();
        const regA = EntityRegistryFactory.create({ type: 'crdt', nodeId: 'pod-a', crdtOptions: { tombstoneTTLMs: 60_000 } } as any) as any;
        const regB = EntityRegistryFactory.create({ type: 'crdt', nodeId: 'pod-b', crdtOptions: { tombstoneTTLMs: 60_000 } } as any) as any;
        await regA.start(); await regB.start();
        const syncA = await startPresenceRegistrySync({ registry: regA, nodeId: 'pod-a', createClient: bus.createClient, env: {} });
        const syncB = await startPresenceRegistrySync({ registry: regB, nodeId: 'pod-b', createClient: bus.createClient, env: {} });
        expect(syncA).not.toBeNull(); expect(syncB).not.toBeNull();

        const presence = { clientId: 'c-connor', channels: ['general', 'doc:d1'], metadata: { userId: 'dev-connor' }, lastHeartbeat: Date.now() };
        await regB.proposeEntity('presence:c-connor', { presence });
        await settle();
        const onA = regA.getEntitiesByPrefix('presence:');
        expect(onA.map((r: any) => r.metadata.presence.clientId)).toEqual(['c-connor']);
        const publishesAfterCreate = bus.published;
        expect(publishesAfterCreate).toBe(1); // B's write only — A applying it does not republish

        await regB.updateEntity('presence:c-connor', { presence: { ...presence, channels: ['general'] } });
        await settle();
        expect(regA.getEntity('presence:c-connor').metadata.presence.channels).toEqual(['general']);

        await regB.releaseEntity('presence:c-connor');
        await settle();
        expect(regA.getEntitiesByPrefix('presence:')).toHaveLength(0);
        expect(bus.published).toBe(3);

        await syncA!.stop(); await syncB!.stop();
        await regA.stop(); await regB.stop();
    });

    it('stays off without Redis, when disabled, and in unit tests unless a client is given', async () => {
        const reg = { on() {}, off() {} };
        expect(await startPresenceRegistrySync({ registry: reg, nodeId: 'n', env: {} })).toBeNull();
        expect(await startPresenceRegistrySync({ registry: reg, nodeId: 'n', env: { REDIS_URL: 'redis://x', WSG_PRESENCE_REGISTRY_SYNC: 'false' } })).toBeNull();
        expect(await startPresenceRegistrySync({ registry: reg, nodeId: 'n', env: { REDIS_URL: 'redis://x', JEST_WORKER_ID: '1' } })).toBeNull();
    });
});
