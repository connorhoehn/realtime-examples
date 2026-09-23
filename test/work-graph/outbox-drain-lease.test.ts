import type { AuthenticatedWorkEvent } from '@connorhoehn/realtime-modules/work-graph';
import { GatewayWorkGraphSourcePublisher } from '../../src/work-graph/sourcePublisher';
import type { WorkGraphSourceOutbox } from '../../src/work-graph/sourceOutbox';
import { OutboxDrainLease, createChatTableLeaseStore } from '../../src/work-graph/outboxDrainLease';

// NFR #54: two gateway replicas, one retained outbox row → one delivery
// attempt per tick fleet-wide, and a survivor takes over when the holder goes.

const event = (): AuthenticatedWorkEvent => ({
  schemaVersion: 1,
  eventId: 'conversation:chat:room:message-54',
  idempotencyKey: 'conversation:chat:room:message-54',
  source: 'conversation',
  occurredAt: '2026-09-23T06:00:00.000Z',
  receivedAt: '2026-09-23T06:00:01.000Z',
  actor: { actorId: 'person-1', organizationId: 'org-1', sourceSubject: 'gateway-subject-1' },
  producer: { serviceId: 'websocket-gateway', organizationId: 'org-1', credentialId: 'gateway-credential-1' },
  resource: { source: 'conversation', resourceId: 'chat:room', resourceVersion: 'message-54' },
  payload: { kind: 'conversation', lifecycle: 'contributed', conversationId: 'chat:room', conversationKind: 'channel' },
});

/** A DynamoDB stand-in that evaluates exactly the conditions the lease store sends. */
function fakeDdb(clock: { now: number }) {
  const rows = new Map<string, { owner: string; expiresAt: number }>();
  const fail = () => Object.assign(new Error('conditional'), { name: 'ConditionalCheckFailedException' });
  const send = jest.fn(async (command: any) => {
    const input = command.input;
    const k = `${input.Key?.channelId?.S ?? input.Item.channelId.S}|${input.Key?.messageId?.S ?? input.Item.messageId.S}`;
    const row = rows.get(k);
    const values = input.ExpressionAttributeValues ?? {};
    switch (command.constructor.name) {
      case 'PutItemCommand': {
        expect(input.ConditionExpression).toBe('attribute_not_exists(messageId) OR expiresAt < :now OR #owner = :owner');
        if (row && !(row.expiresAt < Number(values[':now'].N)) && row.owner !== values[':owner'].S) throw fail();
        rows.set(k, { owner: input.Item.owner.S, expiresAt: Number(input.Item.expiresAt.N) });
        return {};
      }
      case 'UpdateItemCommand':
        if (!row || row.owner !== values[':owner'].S) throw fail();
        row.expiresAt = Number(values[':expiresAt'].N);
        return {};
      case 'DeleteItemCommand':
        if (!row || row.owner !== values[':owner'].S) throw fail();
        rows.delete(k);
        return {};
      case 'GetItemCommand':
        return row ? { Item: { owner: { S: row.owner }, expiresAt: { N: String(row.expiresAt) } } } : {};
      default:
        throw new Error(`unexpected ${command.constructor.name}`);
    }
  });
  void clock;
  return { send, rows };
}

function replica(name: string, shared: { outbox: WorkGraphSourceOutbox; ddb: { send: jest.Mock }; clock: { now: number } }) {
  let attempts = 0;
  const lease = new OutboxDrainLease({
    store: createChatTableLeaseStore({ ddbClient: shared.ddb, tableName: 'chat', now: () => shared.clock.now }),
    ownerId: name,
    ttlMs: 15_000,
    now: () => shared.clock.now,
  });
  const publisher = new GatewayWorkGraphSourcePublisher({
    platformApiUrl: 'http://platform.test',
    serviceAuthSecret: 'shared-secret',
    credentialId: 'gateway-credential-1',
    fetch: (async () => { attempts += 1; return { ok: false, status: 503 } as Response; }) as unknown as typeof fetch,
    retryDelaysMs: [],
    outbox: shared.outbox,
    drainGate: () => lease.isDrainer(),
  });
  const tick = async () => { await lease.tick(); return publisher.drainOnce(); };
  return { lease, publisher, tick, attempts: () => attempts };
}

describe('work-graph source outbox: one drainer across replicas (NFR #54)', () => {
  afterEach(() => jest.useRealTimers());

  function fleet() {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    const clock = { now: 1_790_000_000_000 };
    const rows = new Map<string, AuthenticatedWorkEvent>([[event().eventId, event()]]);
    const outbox: WorkGraphSourceOutbox = {
      put: async (e) => { rows.set(e.eventId, e); },
      list: async (limit) => [...rows.values()].slice(0, limit),
      remove: async (id) => { rows.delete(id); },
    };
    const ddb = fakeDdb(clock);
    const shared = { outbox, ddb, clock };
    return { clock, ddb, a: replica('gw-a', shared), b: replica('gw-b', shared) };
  }

  it('two contenders, one retained row: one delivery attempt per tick fleet-wide', async () => {
    const { clock, a, b } = fleet();
    const results = [];
    for (let i = 0; i < 5; i += 1) {
      results.push(await a.tick(), await b.tick());
      clock.now += 1_000;
    }
    expect(a.attempts() + b.attempts()).toBe(5);
    expect(a.attempts()).toBe(5);
    expect(results.filter((r) => r.skipped === 'not-drainer')).toHaveLength(5);
    await a.lease.stop();
  });

  it('a released lease is taken over on the next tick', async () => {
    const { a, b } = fleet();
    await a.tick();
    await b.tick();
    await a.lease.stop();
    expect((await b.tick()).retained).toBe(1);
    expect(b.lease.isDrainer()).toBe(true);
    expect(a.attempts() + b.attempts()).toBe(2);
    await b.lease.stop();
  });

  it('a holder that dies without releasing is replaced once its lease lapses, not before', async () => {
    const { clock, a, b } = fleet();
    await a.tick();
    // a dies: no heartbeat, no release. Its row says expiresAt = t0 + 15 s.
    const dead = a.attempts();
    clock.now += 14_000;
    expect((await b.tick()).skipped).toBe('not-drainer');
    clock.now += 2_000;
    expect((await b.tick()).retained).toBe(1);
    expect(a.attempts()).toBe(dead);
    await b.lease.stop();
  });

  it('drains never stack on one replica while a slow drain is in flight', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let lists = 0;
    const publisher = new GatewayWorkGraphSourcePublisher({
      platformApiUrl: 'http://platform.test',
      serviceAuthSecret: 'shared-secret',
      credentialId: 'gateway-credential-1',
      fetch: (async () => ({ ok: true, status: 202 })) as unknown as typeof fetch,
      outbox: { put: async () => undefined, list: async () => { lists += 1; await gate; return []; }, remove: async () => undefined },
    });
    const first = publisher.drainOnce();
    expect(await publisher.drainOnce()).toMatchObject({ skipped: 'in-flight' });
    release();
    await first;
    expect(lists).toBe(1);
  });
});
