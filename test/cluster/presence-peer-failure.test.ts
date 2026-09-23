// NFR #51: a dead gateway pod's presence entries leave the survivors' registry
// within the dc FailureDetector's DEAD timeout; a shorter blip only SUSPECTs.
import { EntityRegistryFactory } from 'distributed-core';
import { startPresenceRegistrySync, PRESENCE_OWNER_FAILED_EVENT, PRESENCE_OWNER_RESTORED_EVENT, PRESENCE_HEARTBEAT_TOPIC } from '../../src/cluster/presence-registry-sync';

/** In-memory Redis; `mute(pred)` drops matching messages (a network blip). */
function fakeRedisBus() {
    const subscribers = new Map<string, Set<(message: string, channel: string) => void>>();
    let mute: ((channel: string, message: string) => boolean) | null = null;
    const createClient = () => ({
        isOpen: true,
        async connect() {},
        async publish(channel: string, message: string) {
            if (mute && mute(channel, message)) return 0;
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
    return { createClient, setMute(fn: typeof mute) { mute = fn; } };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const timing = { heartbeatMs: 40, suspectAfterMs: 100, deadAfterMs: 250 };

async function pod(bus: ReturnType<typeof fakeRedisBus>, nodeId: string) {
    const registry = EntityRegistryFactory.create({ type: 'crdt', nodeId, crdtOptions: { tombstoneTTLMs: 60_000 } } as any) as any;
    await registry.start();
    const sync = await startPresenceRegistrySync({ registry, nodeId, createClient: bus.createClient, env: {}, peerTiming: timing });
    return { registry, sync: sync! };
}
const presence = (clientId: string) => ({ presence: { clientId, channels: ['general', 'doc:d1'], metadata: { userId: clientId }, lastHeartbeat: Date.now() } });
const ids = (reg: any) => reg.getEntitiesByPrefix('presence:').map((r: any) => r.entityId).sort();

describe('presence: dead peer detection over Redis heartbeats (NFR #51)', () => {
    it('a killed pod: its viewers leave the survivor within the DEAD timeout, with one owner-failed event', async () => {
        const bus = fakeRedisBus();
        const a = await pod(bus, 'pod-a');
        const b = await pod(bus, 'pod-b');
        await a.registry.proposeEntity('presence:c-frank', presence('c-frank'));
        await b.registry.proposeEntity('presence:c-connor', presence('c-connor'));
        await sleep(150);
        expect(ids(a.registry)).toEqual(['presence:c-connor', 'presence:c-frank']);
        const failed: any[] = [];
        a.registry.on(PRESENCE_OWNER_FAILED_EVENT, (e: any) => failed.push(e));

        const killedAt = Date.now();
        await b.sync.stop();                       // no goodbye, entries not released: a SIGKILL
        while (ids(a.registry).includes('presence:c-connor') && Date.now() - killedAt < 2_000) await sleep(10);
        const took = Date.now() - killedAt;
        expect(ids(a.registry)).toEqual(['presence:c-frank']);
        expect(took).toBeLessThan(600);            // deadAfter 250 ms + one heartbeat + check period
        expect(failed).toHaveLength(1);
        expect(failed[0].nodeId).toBe('pod-b');
        expect(failed[0].records.map((r: any) => r.metadata.presence.clientId)).toEqual(['c-connor']);
        await a.sync.stop();
    });

    it('a blip shorter than the DEAD timeout drops nothing (SUSPECT only)', async () => {
        const bus = fakeRedisBus();
        const a = await pod(bus, 'pod-a');
        const b = await pod(bus, 'pod-b');
        await b.registry.proposeEntity('presence:c-connor', presence('c-connor'));
        await sleep(150);
        const failed: any[] = [];
        a.registry.on(PRESENCE_OWNER_FAILED_EVENT, (e: any) => failed.push(e));
        bus.setMute((channel, message) => channel.includes(PRESENCE_HEARTBEAT_TOPIC) && message.includes('pod-b'));
        await sleep(170);                          // > suspectAfter, < deadAfter
        bus.setMute(null);
        await sleep(200);
        expect(ids(a.registry)).toEqual(['presence:c-connor']);
        expect(failed).toHaveLength(0);
        await a.sync.stop(); await b.sync.stop();
    });

    it('a partitioned pod that comes back re-announces its viewers; a new pod learns existing ones', async () => {
        const bus = fakeRedisBus();
        const a = await pod(bus, 'pod-a');
        const b = await pod(bus, 'pod-b');
        await b.registry.proposeEntity('presence:c-connor', presence('c-connor'));
        await sleep(150);
        bus.setMute((channel, message) => channel.includes(PRESENCE_HEARTBEAT_TOPIC) && message.includes('pod-b'));
        await sleep(450);
        expect(ids(a.registry)).toEqual([]);       // declared dead, dropped
        bus.setMute(null);
        await sleep(400);
        expect(ids(a.registry)).toEqual(['presence:c-connor']); // recovered → re-announced

        const c = await pod(bus, 'pod-c');         // boots after both entries exist
        await sleep(400);
        expect(ids(c.registry)).toEqual(['presence:c-connor']);
        await a.sync.stop(); await b.sync.stop(); await c.sync.stop();
    });
});

describe('presence: a healed peer\'s viewers are announced again (split heal)', () => {
    it('one owner-restored event per dropped entry, none for a blip or for ordinary writes', async () => {
        const bus = fakeRedisBus();
        const a = await pod(bus, 'pod-a');
        const b = await pod(bus, 'pod-b');
        await b.registry.proposeEntity('presence:c-connor', presence('c-connor'));
        await b.registry.proposeEntity('presence:c-dana', presence('c-dana'));
        await sleep(150);
        const restored: any[] = [];
        a.registry.on(PRESENCE_OWNER_RESTORED_EVENT, (e: any) => restored.push(e));

        // A blip below the DEAD timeout drops nothing and so restores nothing.
        bus.setMute((channel, message) => channel.includes(PRESENCE_HEARTBEAT_TOPIC) && message.includes('pod-b'));
        await sleep(170);
        bus.setMute(null);
        await sleep(250);
        expect(restored).toHaveLength(0);

        // A real split: dropped, then c-dana leaves while B is cut off.
        bus.setMute((channel, message) => channel.includes(PRESENCE_HEARTBEAT_TOPIC) && message.includes('pod-b'));
        await sleep(450);
        expect(ids(a.registry)).toEqual([]);
        await b.registry.releaseEntity('presence:c-dana');
        bus.setMute(null);
        await sleep(400);
        expect(ids(a.registry)).toEqual(['presence:c-connor']);
        expect(restored.map((e) => [e.nodeId, e.records.map((r: any) => r.entityId)])).toEqual([
            ['pod-b', ['presence:c-connor']],
        ]);

        // A later ordinary write of a restored entry is not announced again.
        await b.registry.updateEntity('presence:c-connor', presence('c-connor'));
        await sleep(150);
        expect(restored).toHaveLength(1);
        await a.sync.stop(); await b.sync.stop();
    });

    it('the service sends one local `update` per channel with the full entry', () => {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const PresenceService = require('../../src/realtime-fanout/presence-service');
        const local: Array<{ channel: string; message: any }> = [];
        const cluster: any[] = [];
        const router = {
            broadcastToLocalChannel: (channel: string, message: any) => { local.push({ channel, message }); return 1; },
            sendToChannel: async (...args: any[]) => { cluster.push(args); },
            subscribeToChannel: async () => {}, unsubscribeFromChannel: async () => {}, sendToClient() {},
        };
        const { EventEmitter } = require('events');
        const registry = Object.assign(new EventEmitter(), { getEntitiesByPrefix: () => [] });
        const logger = { debug() {}, info() {}, warn() {}, error() {} };
        const svc = new PresenceService(router, { nodeId: 'pod-a' }, logger, null, { presenceRegistry: registry });
        registry.emit(PRESENCE_OWNER_RESTORED_EVENT, {
            nodeId: 'pod-b',
            records: [{ entityId: 'presence:c-connor', metadata: { presence: { clientId: 'c-connor', status: 'away', channels: ['general', 'doc:d1'], metadata: { userId: 'u1' } } } }],
        });
        expect(local.map((f) => f.channel)).toEqual(['presence:general', 'presence:doc:d1']);
        expect(local[0]!.message).toMatchObject({
            type: 'presence', action: 'update',
            presence: { clientId: 'c-connor', status: 'away', channels: ['general', 'doc:d1'], metadata: { userId: 'u1' } },
        });
        expect(cluster).toHaveLength(0);
        svc.setPresenceRegistry(null);
        registry.emit(PRESENCE_OWNER_RESTORED_EVENT, { nodeId: 'pod-b', records: [{ entityId: 'presence:x', metadata: { presence: { channels: ['general'] } } }] });
        expect(local).toHaveLength(2); // detached: no more frames
    });
});

describe('presence service: owner-failed → offline to local subscribers only (NFR #51)', () => {
    it('one local offline frame per viewer channel; nothing sent cluster-wide', () => {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const PresenceService = require('../../src/realtime-fanout/presence-service');
        const local: Array<{ channel: string; message: any }> = [];
        const cluster: any[] = [];
        const router = {
            broadcastToLocalChannel: (channel: string, message: any) => { local.push({ channel, message }); return 1; },
            sendToChannel: async (...args: any[]) => { cluster.push(args); },
            subscribeToChannel: async () => {}, unsubscribeFromChannel: async () => {}, sendToClient() {},
        };
        const { EventEmitter } = require('events');
        const registry = Object.assign(new EventEmitter(), { getEntitiesByPrefix: () => [] });
        const logger = { debug() {}, info() {}, warn() {}, error() {} };
        const svc = new PresenceService(router, { nodeId: 'pod-a' }, logger, null, { presenceRegistry: registry });
        registry.emit(PRESENCE_OWNER_FAILED_EVENT, {
            nodeId: 'pod-b',
            records: [{ entityId: 'presence:c-connor', metadata: { presence: { clientId: 'c-connor', channels: ['general', 'doc:d1'] } } }],
        });
        expect(local.map((f) => f.channel)).toEqual(['presence:general', 'presence:doc:d1']);
        expect(local[0]!.message).toMatchObject({ type: 'presence', action: 'offline', clientId: 'c-connor' });
        expect(cluster).toHaveLength(0);
        svc.setPresenceRegistry(null);
    });
});
