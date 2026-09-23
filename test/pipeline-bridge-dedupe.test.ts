import { EventEmitter } from 'events';
import { PipelineBridge } from '../src/pipeline-bridge/pipeline-bridge';
import { RecentEventIds } from '../src/pipeline-bridge/event-dedupe';

// NFR #35: platform-api sends each live BusEvent on MQ and on Redis; a gateway
// consuming both (PIPELINE_USE_REDIS_RELAY=true alongside MESSAGE_QUEUE_URL)
// fans it out once.

function bridge() {
  const source = new EventEmitter();
  const frames: Array<{ channel: string; eventType: string }> = [];
  const pipelineService = { emitEvent: (channel: string, eventType: string) => { frames.push({ channel, eventType }); } };
  const instance = new PipelineBridge({ eventSource: source, pipelineService, logger: { info() {}, warn() {}, debug() {}, error() {} } } as any);
  instance.start();
  return { source, frames, instance };
}

const busEvent = (id: string, type = 'pipeline:step:started') => ({
  id, type, payload: { runId: 'run-35', stepId: 'load' }, timestamp: 1, version: 7, sourceNodeId: 'platform-a',
});

describe('pipeline bridge: one frame per event id across MQ + Redis (NFR #35)', () => {
  it('both transports deliver the same event → one fan-out; the second copy is counted', () => {
    const { source, frames, instance } = bridge();
    source.emit('event', busEvent('evt-1'));          // MQ subscriber
    source.emit('event', { ...busEvent('evt-1') });    // Redis relay, parsed separately
    expect(frames.filter((f) => f.channel === 'pipeline:run:run-35')).toHaveLength(1);
    expect(instance.duplicatesDropped).toBe(1);
  });

  it('only one transport (either mode) → every event once', () => {
    const { source, frames } = bridge();
    for (const id of ['a', 'b', 'c']) source.emit('event', busEvent(id));
    expect(frames.filter((f) => f.channel === 'pipeline:run:run-35')).toHaveLength(3);
  });

  it('events without an id (webhook-synthesised wire events) are never dropped', () => {
    const { source, frames } = bridge();
    source.emit('event', { eventType: 'pipeline.step.started', payload: { runId: 'run-35' } });
    source.emit('event', { eventType: 'pipeline.step.started', payload: { runId: 'run-35' } });
    expect(frames.filter((f) => f.channel === 'pipeline:run:run-35')).toHaveLength(2);
  });

  it('the id window is bounded by count and age', () => {
    let now = 0;
    const ids = new RecentEventIds(2, 1_000, () => now);
    expect(ids.seen('a')).toBe(false);
    expect(ids.seen('b')).toBe(false);
    expect(ids.seen('c')).toBe(false);   // evicts a
    expect(ids.size).toBe(2);
    expect(ids.seen('a')).toBe(false);
    now = 5_000;
    expect(ids.seen('c')).toBe(false);   // aged out
  });
});
