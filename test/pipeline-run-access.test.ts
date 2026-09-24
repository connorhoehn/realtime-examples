import { EventEmitter } from 'events';
import { PipelineBridge } from '../src/pipeline-bridge/pipeline-bridge';
import PipelineService = require('../src/services/pipeline-service');
import {
  RunMetaStore,
  RunChannelAuthorizer,
  setRunChannelAuthorizer,
  setRunGraphScopes,
  scopedPipelineChannelDenial,
  preauthorizePipelineChannel,
  type PlatformRunAccess,
} from '../src/pipeline-bridge/run-access';
import { checkChannelPermission } from '../src/middleware/authz-middleware';

// NFR #142 (run channels authorized on subscribe), #141 (run owner in the
// shared cache Redis, not one replica's memory), #140 (approval frames reach
// approvers and the owner only).

const quiet = { info() {}, warn() {}, debug() {}, error() {} };
const flush = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };

/** The cache Redis both replicas share. */
function sharedKv() {
  const data = new Map<string, string>();
  return {
    data,
    isReady: true,
    get: async (k: string) => data.get(k) ?? null,
    set: async (k: string, v: string) => { data.set(k, v); return 'OK'; },
  };
}

/** Platform's /internal/pipeline-access/authorize: `doc-1` is readable by alice (editor) and connor (owner). */
function platform(calls: any[] = []): PlatformRunAccess {
  return {
    authorize: async (body) => {
      calls.push(body);
      const readers = new Set(['dev-connor', 'dev-alice']);
      if (body.documentId === 'doc-1') return { allow: readers.has(body.userId), documentId: 'doc-1' };
      if (body.documentId) return { allow: false, documentId: body.documentId, reason: 'document not found' };
      return { allow: false, reason: 'run not known here' };
    },
  };
}

/** One gateway replica: sockets with user contexts, a service, a bridge on a shared kv. */
function replica(users: Record<string, any>, kv: any, calls: any[] = []) {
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
  const store = new RunMetaStore(kv);
  bridge.runMeta = store;
  const authorizer = new RunChannelAuthorizer(store, platform(calls), kv);
  service.runAccess = authorizer;
  bridge.start();
  const events = (id: string) => (inbox[id] ?? []).filter((f) => f.type === 'pipeline:event');
  const errors = (id: string) => (inbox[id] ?? []).filter((f) => f.type === 'error');
  const sub = (id: string, channel: string) => service.handleAction(id, 'subscribe', { channel });
  return { service, bridge, source, subs, inbox, events, errors, sub, authorizer };
}

const users = {
  connor: { userId: 'dev-connor', orgId: 'org', isAdmin: true },
  alice: { userId: 'dev-alice', orgId: 'org', isAdmin: true },
  frank: { userId: 'dev-frank', orgId: 'org', isAdmin: true, roles: ['approver'] },
  ops: { userId: 'dev-ops', orgId: 'org', roles: ['pipeline-observer'] },
};
const started = (runId: string, userId: string, documentId?: string) => ({
  eventType: 'pipeline.run.started',
  payload: { runId, pipelineId: 'audit-rollup-probe', triggeredBy: { userId, triggerType: 'manual', payload: documentId ? { documentId } : {} } },
});
const step = (runId: string, n: number) => ({ eventType: 'pipeline.step.completed', payload: { runId, stepId: `s${n}`, output: { secret: n } } });

describe('pipeline:run:<id> subscribe authorization (NFR #142)', () => {
  const prevSkip = process.env.SKIP_AUTH;
  beforeEach(() => { process.env.SKIP_AUTH = 'true'; });
  afterAll(() => { process.env.SKIP_AUTH = prevSkip; setRunChannelAuthorizer(null); });

  it('owner, document reader and observer receive every frame once; a bystander is refused', async () => {
    const g = replica(users, sharedKv());
    g.source.emit('event', started('r1', 'dev-connor', 'doc-1'));
    await flush();
    for (const who of ['connor', 'alice', 'frank', 'ops']) await g.sub(who, 'pipeline:run:r1');
    for (let i = 1; i <= 3; i++) g.source.emit('event', step('r1', i));
    await flush();

    for (const who of ['connor', 'alice', 'ops']) {
      expect(g.events(who).map((f) => f.payload.stepId)).toEqual(['s1', 's2', 's3']);
      expect(g.errors(who)).toHaveLength(0);
    }
    expect(g.events('frank')).toHaveLength(0);
    expect(g.errors('frank')[0]).toMatchObject({ code: 'AUTHZ_CHANNEL_DENIED', channel: 'pipeline:run:r1', service: 'pipeline' });
  });

  it('a run with no document is its owner\'s only', async () => {
    const g = replica(users, sharedKv());
    g.source.emit('event', started('r2', 'dev-connor'));
    await flush();
    await g.sub('connor', 'pipeline:run:r2');
    await g.sub('alice', 'pipeline:run:r2');
    g.source.emit('event', step('r2', 1));
    await flush();
    expect(g.events('connor')).toHaveLength(1);
    expect(g.events('alice')).toHaveLength(0);
    expect(g.errors('alice')[0]?.code).toBe('AUTHZ_CHANNEL_DENIED');
  });

  it('a deck-revise channel is decided on its document', async () => {
    const g = replica(users, sharedKv());
    await g.sub('alice', 'pipeline:run:deck-revise:doc-1');
    await g.sub('frank', 'pipeline:run:deck-revise:doc-1');
    g.source.emit('event', { eventType: 'pipeline.deck.revise.started', payload: { runId: 'deck-revise:doc-1', userId: 'dev-connor', documentId: 'doc-1' } });
    await flush();
    expect(g.events('alice')).toHaveLength(1);
    expect(g.events('frank')).toHaveLength(0);
    expect(g.errors('frank')).toHaveLength(1);
  });

  it('a subscribe that beats the run start is held, then decided — the owner gets the started frame', async () => {
    const g = replica(users, sharedKv());
    await g.sub('connor', 'pipeline:run:r3');
    await g.sub('frank', 'pipeline:run:r3');
    expect(g.service.hasHeldRunSubscriptions('r3')).toBe(true);
    g.source.emit('event', started('r3', 'dev-connor'));
    g.source.emit('event', step('r3', 1));
    await flush();
    expect(g.events('connor').map((f) => f.eventType)).toEqual(['pipeline.run.started', 'pipeline.step.completed']);
    expect(g.events('frank')).toHaveLength(0);
    expect(g.errors('frank')[0]?.code).toBe('AUTHZ_CHANNEL_DENIED');
  });

  it('decisions are cached: a second subscribe does not ask the platform again', async () => {
    const calls: any[] = [];
    const kv = sharedKv();
    const g = replica(users, kv, calls);
    g.source.emit('event', started('r4', 'dev-connor', 'doc-1'));
    await flush();
    await g.sub('alice', 'pipeline:run:r4');
    await g.service.handleAction('alice', 'unsubscribe', { channel: 'pipeline:run:r4' });
    await g.sub('alice', 'pipeline:run:r4');
    expect(calls).toHaveLength(1);
    expect(kv.data.get('pipeline:runaccess:dev-alice|pipeline:run:r4')).toBe('1');
  });

  it('a grant change takes back refusals: they stay local and forgetRefusals drops them (NFR #196)', async () => {
    const store = new RunMetaStore(null);
    store.remember('r11', { ownerId: 'dev-connor' });
    let shared = false;
    const calls: any[] = [];
    const kv = sharedKv();
    const a = new RunChannelAuthorizer(store, { authorize: async (b: any) => { calls.push(b); return { allow: shared, ownerId: 'dev-connor' }; } }, kv);
    await expect(a.authorize(users.frank, 'pipeline:run:r11')).resolves.toMatchObject({ decision: 'deny' });
    expect(kv.data.has('pipeline:runaccess:dev-frank|pipeline:run:r11')).toBe(false);
    shared = true; // connor adds the run to frank's grant
    await expect(a.authorize(users.frank, 'pipeline:run:r11')).resolves.toMatchObject({ decision: 'deny' });
    expect(calls).toHaveLength(1); // still the cached refusal
    expect(a.forgetRefusals()).toBe(1);
    await expect(a.authorize(users.frank, 'pipeline:run:r11')).resolves.toMatchObject({ decision: 'allow' });
    expect(kv.data.get('pipeline:runaccess:dev-frank|pipeline:run:r11')).toBe('1');
    expect(a.forgetRefusals()).toBe(0); // allows stay
  });

  it('a platform failure refuses', async () => {
    const store = new RunMetaStore(null);
    store.remember('r5', { ownerId: 'dev-connor', documentId: 'doc-1' });
    const a = new RunChannelAuthorizer(store, { authorize: async () => { throw new Error('down'); } });
    await expect(a.authorize(users.alice, 'pipeline:run:r5')).resolves.toMatchObject({ decision: 'deny' });
    await expect(a.authorize(users.connor, 'pipeline:run:r5')).resolves.toMatchObject({ decision: 'allow', via: 'owner' });
  });

  it('raw subscribe and session restore: refused until the async decision allows', async () => {
    const store = new RunMetaStore(null);
    store.remember('r6', { ownerId: 'dev-connor', documentId: 'doc-1' });
    setRunChannelAuthorizer(new RunChannelAuthorizer(store, platform()));
    const alice = { ...users.alice, channels: [] };
    const frank = { ...users.frank, channels: [] };
    expect(checkChannelPermission({ ...users.connor, channels: [] } as any, 'pipeline:run:r6')).toBe(true);
    expect(() => checkChannelPermission(alice as any, 'pipeline:run:r6')).toThrow();
    await preauthorizePipelineChannel(alice, 'pipeline:run:r6');
    expect(checkChannelPermission(alice as any, 'pipeline:run:r6')).toBe(true);
    await preauthorizePipelineChannel(frank, 'pipeline:run:r6');
    expect(() => checkChannelPermission(frank as any, 'pipeline:run:r6')).toThrow();
    setRunChannelAuthorizer(null);
  });
});

describe('the run owner map is shared (NFR #141)', () => {
  const prevSkip = process.env.SKIP_AUTH;
  beforeEach(() => { process.env.SKIP_AUTH = 'true'; });
  afterAll(() => { process.env.SKIP_AUTH = prevSkip; });

  it('a replica that never saw the run start (restarted mid-run) still routes it to the owner', async () => {
    const kv = sharedKv();
    const a = replica(users, kv);
    a.source.emit('event', started('r7', 'dev-connor'));
    await flush();
    expect(JSON.parse(kv.data.get('pipeline:runmeta:r7')!)).toMatchObject({ ownerId: 'dev-connor', pipelineId: 'audit-rollup-probe' });

    // Pod B boots after the start: empty memory, same cache Redis.
    const b = replica(users, kv);
    await b.sub('connor', 'pipeline:all');
    await b.sub('connor', 'pipeline:run:r7');
    await b.sub('frank', 'pipeline:run:r7');
    for (let i = 1; i <= 3; i++) b.source.emit('event', step('r7', i));
    await flush();
    const viewer = b.events('connor').filter((f) => f.channel === 'pipeline:all').map((f) => f.payload.stepId);
    const run = b.events('connor').filter((f) => f.channel === 'pipeline:run:r7').map((f) => f.payload.stepId);
    expect(viewer).toEqual(['s1', 's2', 's3']);
    expect(run).toEqual(['s1', 's2', 's3']);
    expect(b.events('frank')).toHaveLength(0);
  });

  it('a step taken off the queue before the start\'s owner record exists still reaches the owner (NFR #170)', async () => {
    const kv = sharedKv(); // empty: the replica that took the start has not written it yet
    const b = replica(users, kv);
    await b.sub('connor', 'pipeline:all');
    b.source.emit('event', { eventType: 'pipeline.step.started', payload: { runId: 'r9', stepId: 's1', runSeq: 2, runOwnerId: 'dev-connor' } });
    b.source.emit('event', { eventType: 'pipeline.step.started', payload: { runId: 'r10', stepId: 's1', runSeq: 2 } });
    await flush();
    const viewer = b.events('connor').filter((f) => f.channel === 'pipeline:all').map((f) => f.payload.runId);
    expect(viewer).toEqual(['r9']); // no owner on the event, no record: no viewer copy, as before
  });

  it('without a shared store a restarted replica still behaves as #138 (no viewer copy)', async () => {
    const store = new RunMetaStore(null);
    expect(store.shared).toBe(false);
    await expect(store.get('nope')).resolves.toBeNull();
  });
});

describe('approval frames reach approvers and the owner only (NFR #140)', () => {
  const prevSkip = process.env.SKIP_AUTH;
  beforeEach(() => { process.env.SKIP_AUTH = 'true'; });
  afterAll(() => { process.env.SKIP_AUTH = prevSkip; });

  it('named user, role approver, owner and observer get it; a bystander does not', async () => {
    const g = replica({ ...users, bob: { userId: 'dev-bob', orgId: 'org' } }, sharedKv());
    for (const who of ['connor', 'alice', 'frank', 'ops', 'bob']) await g.sub(who, 'pipeline:approvals');
    g.source.emit('event', started('r8', 'dev-connor'));
    g.source.emit('event', { eventType: 'pipeline.approval.requested', payload: { runId: 'r8', stepId: 'gate', approvers: [{ type: 'user', value: 'dev-alice' }, { type: 'role', value: 'approver' }] } });
    g.source.emit('event', { eventType: 'pipeline.approval.recorded', payload: { runId: 'r8', stepId: 'gate', userId: 'dev-alice', decision: 'approve' } });
    await flush();
    const got = (who: string) => g.events(who).filter((f) => f.eventType.startsWith('pipeline.approval.')).map((f) => f.eventType);
    for (const who of ['connor', 'alice', 'frank', 'ops']) {
      expect(got(who)).toEqual(['pipeline.approval.requested', 'pipeline.approval.recorded']);
    }
    expect(got('bob')).toEqual([]);
    expect(g.events('alice').every((f) => f.channel === 'pipeline:approvals')).toBe(true);
  });

  it('raw approval channels: firehose for observers, viewer and role channels for their holder', () => {
    expect(scopedPipelineChannelDenial(users.alice, 'pipeline:approvals')).not.toBeNull();
    expect(scopedPipelineChannelDenial(users.ops, 'pipeline:approvals')).toBeNull();
    expect(scopedPipelineChannelDenial(users.alice, 'pipeline:approvals:viewer:dev-alice')).toBeNull();
    expect(scopedPipelineChannelDenial(users.alice, 'pipeline:approvals:viewer:dev-connor')).not.toBeNull();
    expect(scopedPipelineChannelDenial(users.frank, 'pipeline:approvals:role:approver')).toBeNull();
    expect(scopedPipelineChannelDenial(users.alice, 'pipeline:approvals:role:approver')).not.toBeNull();
  });
});

describe('frames during the subscribe decision are not lost (NFR #142)', () => {
  const prevSkip = process.env.SKIP_AUTH;
  beforeEach(() => { process.env.SKIP_AUTH = 'true'; });
  afterAll(() => { process.env.SKIP_AUTH = prevSkip; });

  it('a reader whose platform check is slow still gets every frame, in order, once', async () => {
    const kv = sharedKv();
    const g = replica(users, kv);
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    g.service.runAccess = new RunChannelAuthorizer(g.bridge.runMeta, {
      authorize: async (body) => { await gate; return { allow: body.userId === 'dev-alice', documentId: 'doc-1' }; },
    }, kv);
    g.source.emit('event', started('r9', 'dev-connor', 'doc-1'));
    await flush();
    const pending = g.sub('alice', 'pipeline:run:r9');
    await flush();
    g.source.emit('event', step('r9', 1));
    g.source.emit('event', step('r9', 2));
    await flush();
    release();
    await pending;
    g.source.emit('event', step('r9', 3));
    await flush();
    expect(g.events('alice').map((f) => f.payload.stepId)).toEqual(['s1', 's2', 's3']);
  });
});

describe('a run shown by a work graph is a run you get live (NFR #172)', () => {
  const graph = { personId: 'dev-connor', day: '2026-09-23', timezone: 'America/New_York' };
  const frank = { userId: 'dev-frank', orgId: 'org' };
  const alice = { userId: 'dev-alice', orgId: 'org' };
  afterEach(() => setRunGraphScopes(null));

  it('the subscribe carries the socket\'s open graph, and the graph\'s answer decides', async () => {
    const asked: any[] = [];
    const store = new RunMetaStore();
    store.remember('run-g', { ownerId: 'dev-connor' });
    const a = new RunChannelAuthorizer(store, {
      authorize: async (body) => { asked.push(body); return body.graphs?.length ? { allow: true, ownerId: 'dev-connor', via: 'work-graph' } as any : { allow: false, ownerId: 'dev-connor' }; },
    });
    setRunGraphScopes((clientId) => (clientId === 'frank-socket' ? [graph] : []));
    await expect(a.authorize(frank, 'pipeline:run:run-g', 'frank-socket')).resolves.toEqual({ decision: 'allow', via: 'work graph' });
    expect(asked[0]).toMatchObject({ userId: 'dev-frank', runId: 'run-g', graphs: [graph] });
    await expect(a.authorize(alice, 'pipeline:run:run-g', 'alice-socket')).resolves.toMatchObject({ decision: 'deny' });
    expect(asked[1].graphs).toBeUndefined();
  });

  it('the pipeline service passes the socket through, so its graph is used', async () => {
    const asked: any[] = [];
    const r = replica({ ...users, frank }, null);
    const store = new RunMetaStore();
    store.remember('run-h', { ownerId: 'dev-connor' });
    r.service.runAccess = new RunChannelAuthorizer(store, { authorize: async (body) => { asked.push(body); return { allow: !!body.graphs, ownerId: 'dev-connor' }; } });
    setRunGraphScopes((clientId) => (clientId === 'frank' ? [graph] : []));
    await r.sub('frank', 'pipeline:run:run-h');
    await flush();
    expect(r.errors('frank')).toEqual([]);
    expect(r.subs.get('pipeline:run:run-h')?.has('frank')).toBe(true);
    expect(asked[0].graphs).toEqual([graph]);
  });
});
