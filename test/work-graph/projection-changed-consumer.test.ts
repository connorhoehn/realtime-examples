// The durable consumer drains work-graph.projection.changed.v1 and re-broadcasts
// each change on pub/sub; it acknowledges only what was broadcast.
import {
  PROJECTION_CHANGED_QUEUE,
  parseProjectionChanged,
  startProjectionChangedConsumer,
  type ProjectionChanged,
} from '../../src/work-graph/projectionChangedConsumer';

const change = (revision: number): ProjectionChanged => ({
  organizationId: 'org-1', actorId: 'person-1', day: '2026-10-27', revision, sourceEventId: `event-${revision}`,
});
const wire = (payload: unknown, eventName = 'work-graph.projection.changed.v1') =>
  JSON.stringify({ eventName, payload, metadata: { publishedBy: 'platform-api' } });

/** An in-memory queue: every unacknowledged message is offered again on the next receive. */
function fakeQueue(bodies: string[], options: { missingProbes?: number } = {}) {
  let missing = options.missingProbes ?? 0;
  const pending = new Map(bodies.map((body, index) => [`receipt-${index}`, body]));
  const methods: string[] = [];
  const fetchImpl = (async (url: string, init: { method: string; signal: AbortSignal }) => {
    // A network round trip: yield to timers and the test between calls.
    await new Promise((resolve) => setImmediate(resolve));
    // Like fetch: an already-aborted signal rejects at once.
    if (init.signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    const path = new URL(url).pathname;
    methods.push(`${init.method} ${path}`);
    expect(path.startsWith(`/api/v1/queues/${PROJECTION_CHANGED_QUEUE}`)).toBe(true);
    if (path.endsWith('/attributes')) {
      if (missing > 0) { missing -= 1; return { ok: false, status: 404 }; }
      return { ok: true, status: 200 };
    }
    if (init.method === 'DELETE') {
      pending.delete(decodeURIComponent(path.split('/').pop()!));
      return { ok: true, status: 200 };
    }
    if (pending.size === 0) {
      // A parked long poll: only an abort ends it.
      await new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
      });
    }
    const messages = [...pending].map(([receipt, body], index) => ({ message_id: `m-${index}`, body, receipt_handle: receipt }));
    return { ok: true, status: 200, json: async () => ({ messages }) };
  }) as unknown as typeof fetch;
  return { fetchImpl, pending, methods };
}

const until = async (condition: () => boolean) => {
  for (let i = 0; i < 200 && !condition(); i += 1) await new Promise((resolve) => setImmediate(resolve));
  expect(condition()).toBe(true);
};
const noSleep = () => new Promise<void>((resolve) => setImmediate(resolve));

describe('projection-changed durable consumer', () => {
  it('re-broadcasts each change and then acknowledges it', async () => {
    const queue = fakeQueue([wire(change(1)), wire(change(2))]);
    const broadcast = jest.fn(async (_change: ProjectionChanged) => {});
    const consumer = startProjectionChangedConsumer({ queueServiceUrl: 'http://mq:3004/', broadcast, fetch: queue.fetchImpl, sleep: noSleep });
    await until(() => queue.pending.size === 0);
    await consumer.stop();
    expect(broadcast.mock.calls.map(([c]) => c)).toEqual([change(1), change(2)]);
  });

  it('retries a change Redis did not accept and acknowledges it once it is', async () => {
    const queue = fakeQueue([wire(change(3))]);
    let redisUp = false;
    const broadcast = jest.fn(async () => { if (!redisUp) throw new Error('redis down'); });
    const consumer = startProjectionChangedConsumer({ queueServiceUrl: 'http://mq:3004', broadcast, fetch: queue.fetchImpl, sleep: noSleep });
    await until(() => broadcast.mock.calls.length >= 2);
    expect(queue.pending.size).toBe(1);
    expect(queue.methods.some((m) => m.startsWith('DELETE'))).toBe(false);
    redisUp = true;
    await until(() => queue.pending.size === 0);
    await consumer.stop();
  });

  it('after its retry window, leaves the change for redelivery', async () => {
    const queue = fakeQueue([wire(change(5))]);
    const broadcast = jest.fn(async () => { throw new Error('redis down'); });
    const consumer = startProjectionChangedConsumer({
      queueServiceUrl: 'http://mq:3004', broadcast, fetch: queue.fetchImpl, sleep: noSleep, retryWindowMs: 0,
    });
    await until(() => queue.methods.filter((m) => m.includes('/messages')).length >= 2);
    await consumer.stop();
    expect(queue.pending.size).toBe(1);
    expect(queue.methods.some((m) => m.startsWith('DELETE'))).toBe(false);
  });

  it('leaves malformed messages to dead-letter, unbroadcast', async () => {
    expect(parseProjectionChanged('not json')).toBeNull();
    expect(parseProjectionChanged(wire(change(1), 'work-graph.pipeline.lifecycle.v1'))).toBeNull();
    expect(parseProjectionChanged(wire({ ...change(1), revision: 0 }))).toBeNull();
    expect(parseProjectionChanged(wire({ ...change(1), day: '27/10/2026' }))).toBeNull();
    const queue = fakeQueue([wire({ organizationId: 'org-1' })]);
    const broadcast = jest.fn(async () => {});
    const consumer = startProjectionChangedConsumer({ queueServiceUrl: 'http://mq:3004', broadcast, fetch: queue.fetchImpl, sleep: noSleep });
    await until(() => queue.methods.filter((m) => m.startsWith('GET') && m.includes('/messages')).length >= 2);
    await consumer.stop();
    expect(broadcast).not.toHaveBeenCalled();
    expect(queue.pending.size).toBe(1);
  });

  it('waits for platform-api to create the queue and never creates it itself', async () => {
    const queue = fakeQueue([wire(change(4))], { missingProbes: 2 });
    const broadcast = jest.fn(async () => {});
    const consumer = startProjectionChangedConsumer({ queueServiceUrl: 'http://mq:3004', broadcast, fetch: queue.fetchImpl, sleep: noSleep });
    await until(() => queue.pending.size === 0);
    await consumer.stop();
    expect(queue.methods.filter((m) => m.endsWith('/attributes'))).toHaveLength(3);
    expect(queue.methods.every((m) => m.startsWith('GET') || m.startsWith('DELETE'))).toBe(true);
  });

  it('stops promptly while a long poll is parked', async () => {
    const queue = fakeQueue([]);
    const consumer = startProjectionChangedConsumer({ queueServiceUrl: 'http://mq:3004', broadcast: async () => {}, fetch: queue.fetchImpl, sleep: noSleep });
    await until(() => queue.methods.some((m) => m.includes('/messages')));
    const started = Date.now();
    await consumer.stop();
    expect(Date.now() - started).toBeLessThan(1_000);
  });
});
