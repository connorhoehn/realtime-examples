import { EventEmitter } from 'events';
import { PipelineBridge } from '../src/pipeline-bridge/pipeline-bridge';
import PipelineService = require('../src/services/pipeline-service');

// NFR #58: with the Redis relay on, every gateway replica pattern-subscribes
// and hears every pipeline event. A cluster send from each replica gave every
// subscriber one copy per replica (measured live: 2 pods → 2 copies of each
// of 10 events). Relay-fed replicas now deliver to their own sockets only.

const quiet = { info() {}, warn() {}, debug() {}, error() {} };

/** N replicas; each has one local socket subscribed to `channel`. */
function cluster(n: number, channel: string) {
  const received: string[][] = Array.from({ length: n }, () => []);
  const replicas = Array.from({ length: n }, (_, i) => {
    const deliverLocal = (_ch: string, frame: any) => { received[i]!.push(`${frame.eventType}#${frame.seq}`); return 1; };
    const router = {
      broadcastToLocalChannel: deliverLocal,
      // cluster send: every replica's local subscribers get it
      sendToChannel: async (ch: string, frame: any) => { for (const r of replicas) r.router.broadcastToLocalChannel(ch, frame); },
    };
    const source = new EventEmitter();
    const service = new PipelineService(router as any, quiet as any, null as any, { eventSource: source } as any);
    const bridge = new PipelineBridge({ eventSource: source, pipelineService: service, logger: quiet } as any);
    bridge.start();
    return { router, source, bridge };
  });
  return { replicas, received, channel };
}

const busEvent = (id: string, version: number) => ({
  id, type: 'pipeline:step:started', payload: { runId: 'run-58', stepId: 'load' }, timestamp: 1, version, sourceNodeId: 'platform-a',
});
const flush = () => new Promise((r) => setImmediate(r));

describe('pipeline bridge fan-out across gateway replicas (NFR #58)', () => {
  it('Redis relay on every replica + local scope → each subscriber gets each event once', async () => {
    const { replicas, received } = cluster(3, 'pipeline:run:run-58');
    for (const r of replicas) r.bridge.setDeliveryScope('local');
    for (const [i, id] of ['e1', 'e2'].entries()) {
      for (const r of replicas) r.source.emit('event', busEvent(id, i + 1)); // every replica hears it
    }
    await flush();
    // run channel + pipeline:all, per replica: 2 events × 2 channels
    for (const got of received) expect(got.sort()).toEqual(['pipeline.step.started#1', 'pipeline.step.started#1', 'pipeline.step.started#2', 'pipeline.step.started#2']);
  });

  it('the old cluster scope under the same relay duplicates per replica (the measured bug)', async () => {
    const { replicas, received } = cluster(2, 'pipeline:run:run-58');
    for (const r of replicas) r.source.emit('event', busEvent('e1', 1));
    await flush();
    for (const got of received) expect(got).toHaveLength(4); // 2 channels × 2 replicas
  });

  it('MQ + Redis on one replica, Redis on the other → still once each (MQ copy deduped by id)', async () => {
    const { replicas, received } = cluster(2, 'pipeline:run:run-58');
    for (const r of replicas) r.bridge.setDeliveryScope('local');
    replicas[0]!.source.emit('event', busEvent('e1', 1)); // MQ work queue: replica 0 only
    replicas[0]!.source.emit('event', busEvent('e1', 1)); // its Redis copy
    replicas[1]!.source.emit('event', busEvent('e1', 1)); // replica 1's Redis copy
    await flush();
    for (const got of received) expect(got).toHaveLength(2);
    expect(replicas[0]!.bridge.duplicatesDropped).toBe(1);
  });

  it('MQ only (no relay) keeps cluster delivery: the one consuming replica reaches every subscriber', async () => {
    const { replicas, received } = cluster(2, 'pipeline:run:run-58');
    replicas[1]!.source.emit('event', busEvent('e1', 1));
    await flush();
    for (const got of received) expect(got).toHaveLength(2);
  });
});
