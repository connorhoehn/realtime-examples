import { EventEmitter } from 'events';
import { PipelineBridge } from '../src/pipeline-bridge/pipeline-bridge';
import PipelineService = require('../src/services/pipeline-service');
import {
  RunOwnerIndex,
  mayObservePipelineFirehose,
  pipelineChannelDenial,
} from '../src/pipeline-bridge/pipeline-scope';
import { checkChannelPermission } from '../src/middleware/authz-middleware';

// NFR #138: `pipeline:all` carried every pipeline event of the deployment to
// every signed-in socket. An ordinary client's `pipeline:all` now lands on its
// own viewer channel — the events of runs it started — and the firehose is
// for observers only.

const quiet = { info() {}, warn() {}, debug() {}, error() {} };
const flush = () => new Promise((r) => setImmediate(r));

/** One replica, sockets keyed by client id with a user context each. */
function gateway(users: Record<string, { userId: string; isAdmin?: boolean; roles?: string[] }>) {
  const subs = new Map<string, Set<string>>();
  const inbox: Record<string, any[]> = {};
  const router = {
    getClientData: (id: string) => ({ userContext: users[id] }),
    subscribeToChannel: async (id: string, ch: string) => { (subs.get(ch) ?? subs.set(ch, new Set()).get(ch)!).add(id); return true; },
    unsubscribeFromChannel: async (id: string, ch: string) => { subs.get(ch)?.delete(id); },
    broadcastToLocalChannel: (ch: string, frame: any) => { for (const id of subs.get(ch) ?? []) (inbox[id] ??= []).push(frame); return 1; },
    sendToChannel: async (ch: string, frame: any) => { router.broadcastToLocalChannel(ch, frame); },
    sendToClient: (id: string, msg: any) => { (inbox[id] ??= []).push(msg); },
  };
  const source = new EventEmitter();
  const service = new PipelineService(router as any, quiet as any, null as any, { eventSource: source } as any);
  service.sendToClient = (id: string, msg: any) => router.sendToClient(id, msg);
  const bridge = new PipelineBridge({ eventSource: source, pipelineService: service, logger: quiet } as any);
  bridge.start();
  const events = (id: string) => (inbox[id] ?? []).filter((f) => f.type === 'pipeline:event');
  return { service, source, subs, inbox, events };
}

const started = (runId: string, userId: string) => ({ eventType: 'pipeline.run.started', payload: { runId, triggeredBy: { userId } } });
const step = (runId: string) => ({ eventType: 'pipeline.step.completed', payload: { runId, stepId: 's', output: { secret: 1 } } });

describe('pipeline:all is scoped to the viewer (NFR #138)', () => {
  const prevSkip = process.env.SKIP_AUTH;
  beforeEach(() => { process.env.SKIP_AUTH = 'true'; });
  afterAll(() => { process.env.SKIP_AUTH = prevSkip; });

  it('an ordinary client gets its own runs on pipeline:all and none of anyone else', async () => {
    const g = gateway({ a: { userId: 'alice', isAdmin: true }, b: { userId: 'bob', isAdmin: true } });
    await g.service.handleAction('a', 'subscribe', { channel: 'pipeline:all' });
    await g.service.handleAction('b', 'subscribe', { channel: 'pipeline:all' });
    expect(g.inbox.a!.find((m) => m.action === 'subscribed')).toMatchObject({ channel: 'pipeline:all', scope: 'viewer' });

    for (const e of [started('r-a', 'alice'), step('r-a'), started('r-b', 'bob'), step('r-b'), step('r-b')]) g.source.emit('event', e);
    await flush();

    expect(g.events('a').map((f) => f.payload.runId)).toEqual(['r-a', 'r-a']);
    expect(g.events('b').map((f) => f.payload.runId)).toEqual(['r-b', 'r-b', 'r-b']);
    expect(g.events('a').every((f) => f.channel === 'pipeline:all')).toBe(true);
  });

  it('an observer still gets the firehose; unsubscribe releases the viewer channel', async () => {
    const g = gateway({ o: { userId: 'ops', roles: ['pipeline-observer'] }, a: { userId: 'alice' } });
    await g.service.handleAction('o', 'subscribe', { channel: 'pipeline:all' });
    await g.service.handleAction('a', 'subscribe', { channel: 'pipeline:all' });
    await g.service.handleAction('a', 'unsubscribe', { channel: 'pipeline:all' });
    for (const e of [started('r-b', 'bob'), step('r-b')]) g.source.emit('event', e);
    await flush();
    expect(g.events('o')).toHaveLength(2);
    expect(g.events('a')).toHaveLength(0);
    expect(g.subs.get('pipeline:viewer:alice')?.size ?? 0).toBe(0);
  });

  it('a run this replica never saw start reaches no viewer; an event naming its actor does', async () => {
    const g = gateway({ a: { userId: 'alice' } });
    await g.service.handleAction('a', 'subscribe', { channel: 'pipeline:all' });
    g.source.emit('event', step('r-unknown'));
    g.source.emit('event', { eventType: 'pipeline.deck.revise.started', payload: { runId: 'deck-revise:d1', userId: 'alice' } });
    await flush();
    expect(g.events('a').map((f) => f.payload.runId)).toEqual(['deck-revise:d1']);
  });
});

describe('pipeline channel authorization (NFR #138)', () => {
  const prevSkip = process.env.SKIP_AUTH;
  afterAll(() => { process.env.SKIP_AUTH = prevSkip; });

  it('SKIP_AUTH admin is not an observer; a verified admin or the role is', () => {
    process.env.SKIP_AUTH = 'true';
    expect(mayObservePipelineFirehose({ userId: 'x', isAdmin: true })).toBe(false);
    expect(mayObservePipelineFirehose({ userId: 'x', roles: ['pipeline-observer'] })).toBe(true);
    process.env.SKIP_AUTH = 'false';
    expect(mayObservePipelineFirehose({ userId: 'x', isAdmin: true })).toBe(true);
    expect(mayObservePipelineFirehose({ userId: 'x', isAdmin: false })).toBe(false);
  });

  it('raw subscriptions: firehose and other viewers refused, own viewer channel and run channels allowed', () => {
    process.env.SKIP_AUTH = 'true';
    const alice = { userId: 'alice', channels: [], isAdmin: true, orgId: 'dev-org' };
    expect(pipelineChannelDenial(alice, 'pipeline:viewer:alice')).toBeNull();
    expect(() => checkChannelPermission(alice, 'pipeline:all')).toThrow();
    expect(() => checkChannelPermission(alice, 'pipeline:viewer:bob')).toThrow();
    expect(checkChannelPermission(alice, 'pipeline:viewer:alice')).toBe(true);
    expect(checkChannelPermission(alice, 'pipeline:run:r-1')).toBe(true);
  });

  it('the owner index is bounded', () => {
    const idx = new RunOwnerIndex(2);
    for (const r of ['r1', 'r2', 'r3']) idx.observe('pipeline.run.started', { runId: r, triggeredBy: { userId: `u-${r}` } });
    expect(idx.size).toBe(2);
    expect(idx.ownerOf({ runId: 'r1' })).toBeNull();
    expect(idx.ownerOf({ runId: 'r3' })).toBe('u-r3');
  });
});
