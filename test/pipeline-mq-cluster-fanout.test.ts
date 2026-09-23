import { EventEmitter } from 'events';
import { PipelineBridge } from '../src/pipeline-bridge/pipeline-bridge';
import { startMqClusterFanout } from '../src/pipeline-bridge/mq-cluster-fanout';
import PipelineService = require('../src/services/pipeline-service');

// NFR #63: MQ gives each pipeline event to ONE gateway replica. The consuming
// replica republishes it over dc pub/sub so every replica hears it: frames
// reach each subscriber exactly once and the replica holding the run's ledger
// entry (the one that accepted the trigger) sees the lifecycle event.

const quiet = { info() {}, warn() {}, debug() {}, error() {} };
const flush = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };

/** In-memory dc-like pub/sub: delivers to every subscriber with the publisher's node id, self included. */
function fakeRedis() {
  const subs = new Map<string, { topic: string; handler: Function }>();
  let n = 0;
  return (nodeId: string) => ({
    publish: async (topic: string, payload: unknown) => {
      const wire = JSON.parse(JSON.stringify(payload)); // crosses Redis as JSON
      for (const s of subs.values()) if (s.topic === topic) s.handler(topic, wire, { publisherNodeId: nodeId });
    },
    subscribe: (topic: string, handler: Function) => { const id = `s${++n}`; subs.set(id, { topic, handler }); return id; },
    unsubscribe: (id: string) => subs.delete(id),
  });
}

function cluster(n: number, { fanout = true, relay = false } = {}) {
  const received: string[][] = Array.from({ length: n }, () => []);
  const lifecycleSeen: string[][] = Array.from({ length: n }, () => []);
  const bus = fakeRedis();
  const replicas = Array.from({ length: n }, (_, i) => {
    const router = {
      broadcastToLocalChannel: (_ch: string, frame: any) => { received[i]!.push(`${frame.channel}|${frame.eventType}#${frame.seq}`); return 1; },
      sendToChannel: async (ch: string, frame: any) => { for (const r of replicas) r.router.broadcastToLocalChannel(ch, frame); },
    };
    const source = new EventEmitter();
    const service: any = new PipelineService(router as any, quiet as any, null as any, { eventSource: source } as any);
    const original = service.emitEvent.bind(service);
    service.emitEvent = async (ch: string, type: string, payload: any, ...rest: any[]) => {
      if (ch === 'pipeline:all') lifecycleSeen[i]!.push(type);
      return original(ch, type, payload, ...rest);
    };
    const bridge = new PipelineBridge({ eventSource: source, pipelineService: service, logger: quiet } as any);
    bridge.start();
    const fan = fanout ? startMqClusterFanout({ eventSource: source, pubSub: bus(`node-${i}`) as any, localNodeId: `node-${i}`, logger: quiet }) : null;
    if (fan || relay) bridge.setDeliveryScope('local');
    return { router, source, bridge, fan, mqIngress: fan ? fan.ingress : source };
  });
  return { replicas, received, lifecycleSeen };
}

const busEvent = (id: string, version: number, type = 'pipeline:run:started') => ({
  id, type, payload: { runId: 'run-63', pipelineId: 'p' }, timestamp: 1, version, sourceNodeId: 'platform-a',
});

describe('MQ cluster fan-out across gateway replicas (NFR #63)', () => {
  it('MQ only: the event consumed by replica 1 reaches every replica once — frames and the lifecycle hook', async () => {
    const { replicas, received, lifecycleSeen } = cluster(3);
    replicas[1]!.mqIngress.emit('event', busEvent('e1', 1));
    replicas[2]!.mqIngress.emit('event', busEvent('e2', 2, 'pipeline:run:completed'));
    await flush();
    for (const got of received) expect(got).toHaveLength(4); // 2 events × (run channel + pipeline:all)
    for (const got of received) expect(new Set(got).size).toBe(4);
    // replica 0 (the trigger's ledger holder) consumed nothing from MQ but saw both transitions
    for (const seen of lifecycleSeen) expect(seen.sort()).toEqual(['pipeline.run.completed', 'pipeline.run.started']);
  });

  it('MQ + Redis relay: MQ copy, relay copies and the fan-out copy collapse to one per replica', async () => {
    const { replicas, received } = cluster(2, { relay: true });
    replicas[0]!.mqIngress.emit('event', busEvent('e1', 1)); // MQ: replica 0 (+ fan-out to replica 1)
    for (const r of replicas) r.source.emit('event', busEvent('e1', 1)); // relay copy on every replica
    await flush();
    for (const got of received) expect(got).toHaveLength(2);
    expect(replicas[0]!.bridge.duplicatesDropped + replicas[1]!.bridge.duplicatesDropped).toBe(2);
  });

  it('a replica ignores its own republish (publisher node id) and counts what it did', async () => {
    const { replicas, received } = cluster(2);
    replicas[0]!.mqIngress.emit('event', busEvent('e1', 1));
    await flush();
    expect(received[0]).toHaveLength(2);
    expect(replicas[0]!.fan!.stats).toMatchObject({ consumed: 1, republished: 1, received: 0 });
    expect(replicas[1]!.fan!.stats).toMatchObject({ consumed: 0, received: 1 });
    expect(replicas[0]!.bridge.duplicatesDropped).toBe(0);
  });

  it('without the fan-out, the lifecycle hook only runs on the consuming replica (the measured gap)', async () => {
    const { replicas, lifecycleSeen } = cluster(2, { fanout: false });
    replicas[1]!.mqIngress.emit('event', busEvent('e1', 1));
    await flush();
    expect(lifecycleSeen[0]).toEqual([]);
    expect(lifecycleSeen[1]).toEqual(['pipeline.run.started']);
  });

  it('a failed republish is counted and does not stop local delivery', async () => {
    const source = new EventEmitter();
    const got: unknown[] = [];
    source.on('event', (e) => got.push(e));
    const fan = startMqClusterFanout({ eventSource: source, localNodeId: 'n', logger: quiet,
      pubSub: { publish: async () => { throw new Error('redis down'); }, subscribe: () => 's', unsubscribe: () => true } });
    fan.ingress.emit('event', busEvent('e1', 1));
    await flush();
    expect(got).toHaveLength(1);
    expect(fan.stats.publishErrors).toBe(1);
  });

  it('frames carry the BusEvent id (NFR #60: seq restarts on a fresh platform pod, the id does not)', async () => {
    const frames: any[] = [];
    const router = { broadcastToLocalChannel: (_c: string, f: any) => { frames.push(f); return 1; }, sendToChannel: async (_c: string, f: any) => { frames.push(f); } };
    const source = new EventEmitter();
    const service = new PipelineService(router as any, quiet as any, null as any, { eventSource: source } as any);
    const bridge = new PipelineBridge({ eventSource: source, pipelineService: service, logger: quiet } as any);
    bridge.start();
    source.emit('event', busEvent('evt-60', 3));
    await flush();
    expect(frames.map((f) => [f.channel, f.eventId, f.seq])).toEqual([['pipeline:run:run-63', 'evt-60', 3], ['pipeline:all', 'evt-60', 3]]);
  });
});
