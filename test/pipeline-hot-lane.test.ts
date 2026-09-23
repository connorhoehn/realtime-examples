import { EventEmitter } from 'events';
import { PipelineBridge } from '../src/pipeline-bridge/pipeline-bridge';
import PipelineService = require('../src/services/pipeline-service');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { start } = require('../src/pipeline-relay');

// NFR #130: in MQ-only mode (PIPELINE_USE_REDIS_RELAY=false) platform-api keeps
// checkpoints, heartbeats, context patches and pipeline:llm:* off MQ, and the
// gateway ran no Redis relay — so they reached no socket. The relay now runs
// as the hot lane (event-catalog isPipelineHotLaneEvent) on every replica.

const quiet = { info() {}, warn() {}, debug() {}, error() {} };
const flush = () => new Promise((r) => setImmediate(r));

function stubRedis() {
  let listener: ((m: string, c: string) => void) | null = null;
  return {
    deliver: (m: string) => listener!(m, 'dcore:topic:pipeline.events.run'),
    on() {}, async connect() {}, async quit() {}, async pUnsubscribe() {},
    async pSubscribe(_p: string, h: any) { listener = h; },
  };
}

/** N replicas, one local socket each on the run channel; each has its own relay. */
async function cluster(n: number, lane: 'all' | 'hot', scope: 'cluster' | 'local') {
  const received: string[][] = Array.from({ length: n }, () => []);
  const replicas: any[] = [];
  for (let i = 0; i < n; i++) {
    const router = {
      broadcastToLocalChannel: (ch: string, frame: any) => { if (ch === 'pipeline:run:r130') received[i]!.push(frame.eventType); return 1; },
      sendToChannel: async (ch: string, frame: any) => { for (const r of replicas) r.router.broadcastToLocalChannel(ch, frame); },
    };
    const source = new EventEmitter();
    const service = new PipelineService(router as any, quiet as any, null as any, { eventSource: source } as any);
    const bridge = new PipelineBridge({ eventSource: source, pipelineService: service, logger: quiet } as any);
    bridge.start();
    bridge.setDeliveryScope(scope);
    const redis = stubRedis();
    const relay = await start({ eventSource: source, logger: quiet, lane, _redisFactory: () => redis });
    replicas.push({ router, source, bridge, redis, relay });
  }
  return { replicas, received };
}

const ev = (id: string, type: string, payload: object = {}) => ({
  id, type, payload: { runId: 'r130', stepId: 'llm', ...payload }, timestamp: 1, version: 1, sourceNodeId: 'platform-a',
});
const events = [
  ev('e1', 'pipeline:step:started'),
  ev('e2', 'pipeline:llm:token', { token: 'Hel' }),
  ev('e3', 'pipeline:llm:token', { token: 'lo' }),
  ev('e4', 'pipeline:run:checkpoint', { checkpoint: {} }),
  ev('e5', 'pipeline:step:heartbeat'),
  ev('e6', 'pipeline:step:completed'),
];
const isMqLane = (t: string) => t === 'pipeline:step:started' || t === 'pipeline:step:completed';

/** Platform's two transports: every event on Redis (every replica), MQ-lane ones on MQ (one replica). */
function publish(replicas: any[], mqConsumer: number, mqFanout: boolean) {
  for (const e of events) {
    for (const r of replicas) r.redis.deliver(JSON.stringify(e));
    if (!isMqLane(e.type)) continue;
    const targets = mqFanout ? replicas : [replicas[mqConsumer]];
    for (const r of targets) r.source.emit('event', JSON.parse(JSON.stringify(e)));
  }
}

describe('pipeline hot lane (NFR #130)', () => {
  it('MQ-only + dc fan-out: 2 replicas each deliver every event exactly once, to their own socket', async () => {
    const { replicas, received } = await cluster(2, 'hot', 'local');
    publish(replicas, 1, true);
    await flush();
    for (const got of received) expect(got).toHaveLength(events.length);
    for (const got of received) expect(new Set(got).size).toBe(5); // started, token, checkpoint, heartbeat, completed
    expect(received[0]!.filter((t) => t.includes('token'))).toHaveLength(2);
    expect(received[0]!.filter((t) => t.includes('checkpoint'))).toHaveLength(1);
    for (const r of replicas) {
      expect(r.relay.stats).toMatchObject({ lane: 'hot', relayed: 4, skippedMqLane: 2 });
      expect(r.bridge.duplicatesDropped).toBe(0);
    }
  });

  it('MQ-only without fan-out: MQ copies keep cluster scope, hot copies stay local — still once each', async () => {
    const { replicas, received } = await cluster(2, 'hot', 'cluster');
    publish(replicas, 0, false);
    await flush();
    for (const got of received) expect(got).toHaveLength(events.length);
  });

  it('an MQ-lane body over the MQ cap rides the hot lane (the platform relay skipped it)', async () => {
    const { replicas, received } = await cluster(1, 'hot', 'local');
    const big = ev('e9', 'pipeline:step:completed', { output: 'x'.repeat(210 * 1024) });
    replicas[0].redis.deliver(JSON.stringify(big));
    await flush();
    expect(received[0]).toHaveLength(1);
    expect(replicas[0].relay.stats.relayed).toBe(1);
  });

  it('relay mode (lane=all) is unchanged: every event once per socket, MQ copy deduped by id', async () => {
    const { replicas, received } = await cluster(2, 'all', 'local');
    publish(replicas, 0, false);
    await flush();
    for (const got of received) expect(got).toHaveLength(events.length);
    expect(replicas[0].bridge.duplicatesDropped).toBe(2);
    expect(replicas[1].bridge.duplicatesDropped).toBe(0);
  });

  it('before the fix (no relay in MQ-only mode) the hot events never arrive', async () => {
    const { replicas, received } = await cluster(2, 'hot', 'local');
    for (const e of events) if (isMqLane(e.type)) for (const r of replicas) r.source.emit('event', e);
    await flush();
    for (const got of received) expect(got).toHaveLength(2);
  });
});
