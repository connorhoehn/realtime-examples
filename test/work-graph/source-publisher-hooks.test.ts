import { verifyEnvelope, SERVICE_AUTH_HEADER } from '@connorhoehn/service-runtime';
import type { AuthenticatedWorkEvent } from '@connorhoehn/realtime-modules/work-graph';
import { GatewayWorkGraphSourcePublisher, WorkGraphSourcePublishError } from '../../src/work-graph/sourcePublisher';
import { GatewayWorkGraphSourceHooks } from '../../src/work-graph/sourceHooks';
import type { WorkGraphSourceOutbox } from '../../src/work-graph/sourceOutbox';

const event = (): AuthenticatedWorkEvent => ({
  schemaVersion: 1,
  eventId: 'conversation:chat:room:message-1',
  idempotencyKey: 'conversation:chat:room:message-1',
  source: 'conversation',
  occurredAt: '2026-09-19T15:00:00.000Z',
  receivedAt: '2026-09-19T15:00:01.000Z',
  actor: { actorId: 'person-1', organizationId: 'org-1', sourceSubject: 'gateway-subject-1' },
  producer: { serviceId: 'websocket-gateway', organizationId: 'org-1', credentialId: 'gateway-credential-1' },
  resource: { source: 'conversation', resourceId: 'chat:room', resourceVersion: 'message-1' },
  payload: { kind: 'conversation', lifecycle: 'contributed', conversationId: 'chat:room', conversationKind: 'channel' },
});

function publisher(responses: Array<{ ok: boolean; status: number }> = [{ ok: true, status: 202 }]) {
  const requests: Array<{ url: string; init: RequestInit }> = [];
  const fetch = jest.fn(async (url: string, init: RequestInit) => {
    requests.push({ url, init });
    const next = responses.shift() ?? { ok: true, status: 202 };
    return { ...next } as Response;
  }) as unknown as typeof globalThis.fetch;
  const instance = new GatewayWorkGraphSourcePublisher({
    platformApiUrl: 'http://platform.test/',
    serviceAuthSecret: 'shared-secret',
    credentialId: 'gateway-credential-1',
    fetch,
    retryDelaysMs: [0, 0],
  });
  return { instance, requests, fetch };
}

describe('GatewayWorkGraphSourcePublisher', () => {
  it('signs the exact source event with websocket-gateway identity', async () => {
    const { instance, requests } = publisher();
    const sourceEvent = event();

    await instance.publish(sourceEvent);

    expect(requests).toHaveLength(1);
    expect(requests[0].url).toBe('http://platform.test/internal/work-graph/ingest');
    expect(JSON.parse(requests[0].init.body as string)).toEqual(sourceEvent);
    const verification = verifyEnvelope((requests[0].init.headers as Record<string, string>)[SERVICE_AUTH_HEADER], {
      secret: 'shared-secret',
      allowedServices: ['websocket-gateway'],
      payload: sourceEvent,
      ttlSec: 300,
    });
    expect(verification).toEqual({ ok: true, serviceId: 'websocket-gateway' });
  });

  it('retries transient failures and reports exhausted delivery', async () => {
    const errors: string[] = [];
    const { instance, fetch } = (() => {
      const requests: unknown[] = [];
      const fetchImpl = jest.fn(async () => {
        requests.push(1);
        return { ok: false, status: 503 } as Response;
      }) as unknown as typeof globalThis.fetch;
      return {
        instance: new GatewayWorkGraphSourcePublisher({
          platformApiUrl: 'http://platform.test', serviceAuthSecret: 'shared-secret', credentialId: 'gateway-credential-1',
          fetch: fetchImpl, retryDelaysMs: [0, 0], sleep: async () => undefined,
          logger: { error: (message) => errors.push(message) },
        }), fetch: fetchImpl,
      };
    })();

    await expect(instance.publish(event())).rejects.toBeInstanceOf(WorkGraphSourcePublishError);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(errors).toEqual(['work graph source delivery exhausted']);
  });

  it('retains a committed source event durably and drains it after platform recovery', async () => {
    const rows = new Map<string, AuthenticatedWorkEvent>();
    const outbox: WorkGraphSourceOutbox = {
      put: async (value) => { if (!rows.has(value.eventId)) rows.set(value.eventId, value); },
      list: async (limit) => [...rows.values()].slice(0, limit),
      remove: async (eventId) => { rows.delete(eventId); },
    };
    let available = false;
    const fetch = jest.fn(async () => ({ ok: available, status: available ? 202 : 503 } as Response)) as unknown as typeof globalThis.fetch;
    const instance = new GatewayWorkGraphSourcePublisher({
      platformApiUrl: 'http://platform.test',
      serviceAuthSecret: 'shared-secret',
      credentialId: 'gateway-credential-1',
      fetch,
      retryDelaysMs: [],
      outbox,
    });
    await expect(instance.publish(event())).rejects.toBeInstanceOf(WorkGraphSourcePublishError);
    expect([...rows.keys()]).toEqual([event().eventId]);
    available = true;
    await expect(instance.drainOnce()).resolves.toEqual({ delivered: 1, retained: 0 });
    expect(rows.size).toBe(0);
  });
});

describe('GatewayWorkGraphSourceHooks', () => {
  function hooks(fetch?: typeof globalThis.fetch) {
    const { instance, requests } = publisher();
    const usedPublisher = fetch ? new GatewayWorkGraphSourcePublisher({
      platformApiUrl: 'http://platform.test', serviceAuthSecret: 'shared-secret', credentialId: 'gateway-credential-1', fetch,
    }) : instance;
    const failures: string[] = [];
    return {
      requests,
      failures,
      hooks: new GatewayWorkGraphSourceHooks({
        publisher: usedPublisher,
        identities: {
          resolveUser: async (userId) => userId === 'user-1'
            ? { actorId: 'person-1', organizationId: 'org-1', sourceSubject: 'gateway-subject-1' } : null,
          resolveClient: async (clientId) => clientId === 'client-1'
            ? { actorId: 'person-1', organizationId: 'org-1', sourceSubject: 'gateway-subject-1' } : null,
        },
        now: () => new Date('2026-09-19T15:00:01.000Z'),
        onFailure: (failure) => failures.push(failure.reason),
      }),
    };
  }

  it('observes only a persisted conversation message and never its text or caller actor fields', async () => {
    const { hooks: sourceHooks, requests } = hooks();
    const chat: any = {
      async _persistMessage(_message: unknown) {},
      membershipStore: { listMembers: async () => [] },
    };
    sourceHooks.attachChatService(chat);
    await chat._persistMessage({
      id: 'm-1', channel: 'chat:room', userId: 'user-1', timestamp: '2026-09-19T15:00:00.000Z', message: 'secret message',
      metadata: { actorId: 'forged', organizationId: 'forged' },
    });
    const published = JSON.parse(requests[0].init.body as string) as AuthenticatedWorkEvent;
    expect(published.actor).toEqual({ actorId: 'person-1', organizationId: 'org-1', sourceSubject: 'gateway-subject-1' });
    expect(JSON.stringify(published)).not.toContain('secret message');
    expect(JSON.stringify(published)).not.toContain('forged');
  });

  it('labels a channel from its identifier without copying message content', async () => {
    const { hooks: sourceHooks, requests } = hooks();
    await sourceHooks.onConversationMessage({
      id: 'm-channel', clientId: 'client-1', userId: 'user-1',
      channel: 'room:active-now-browser-room', timestamp: '2026-09-19T15:00:00.000Z',
      message: 'private draft details',
    });
    const published = JSON.parse(requests[0].init.body as string) as AuthenticatedWorkEvent;
    expect(published.payload).toMatchObject({ safeLabel: '#active-now-browser-room' });
    expect(JSON.stringify(published)).not.toContain('private draft details');
  });

  it('publishes a document revision only after CRDT snapshot persistence and emits a deletion after metadata removal', async () => {
    const { hooks: sourceHooks, requests } = hooks();
    const metadata = new Map([['doc-1', { documentId: 'doc-1' }]]);
    const crdt: any = {
      channelStates: new Map<string, { operationsSinceSnapshot: number }>(),
      snapshotManager: { writeSnapshot: jest.fn(async () => undefined) },
      metadataService: { metadataStore: { getDocument: async (id: string) => metadata.get(id) ?? null } },
      async handleUpdate(_clientId: string, input: { channel: string }) {
        this.channelStates.set(input.channel, { operationsSinceSnapshot: 0 });
        await this.snapshotManager.writeSnapshot(input.channel);
      },
      async handleAction(_clientId: string, action: string, data: any) {
        if (action === 'deleteDocument') metadata.delete(data.documentId);
      },
    };
    sourceHooks.attachCrdtService(crdt);
    await crdt.handleUpdate('client-1', { channel: 'doc:doc-1', update: 'AAE=' });
    await crdt.handleAction('client-1', 'deleteDocument', { documentId: 'doc-1' });

    const published = requests.map((request) => JSON.parse(request.init.body as string) as AuthenticatedWorkEvent);
    expect(published).toHaveLength(2);
    expect(published[0].payload).toMatchObject({ kind: 'document', lifecycle: 'revision-saved', documentId: 'doc-1', attributedActorId: 'person-1' });
    expect(published[1].payload).toMatchObject({ kind: 'document', lifecycle: 'deleted', documentId: 'doc-1', attributedActorId: 'person-1' });
  });

  it('observes a membership transition only after the durable roster changed', async () => {
    const { hooks: sourceHooks, requests } = hooks();
    const members: any[] = [];
    const chat: any = {
      async _persistMessage(_message: unknown) {},
      membershipStore: { listMembers: async () => [...members] },
      _resolveIdentity: () => ({ userId: 'user-1' }),
      async handleAddMembers(_clientId: string, input: any) {
        members.push({ userId: input.userIds[0], addedBy: 'user-1', addedAt: '2026-09-19T15:00:00.000Z', removedAt: null });
      },
      async handleRemoveMember(_clientId: string, input: any) {
        const row = members.find((member) => member.userId === input.userId);
        if (row) row.removedAt = '2026-09-19T15:01:00.000Z';
      },
    };
    sourceHooks.attachChatService(chat);
    await chat.handleAddMembers('client-1', { channel: 'chat:room', userIds: ['user-2'] });
    await chat.handleRemoveMember('client-1', { channel: 'chat:room', userId: 'user-2' });

    const payloads = requests.map((request) => JSON.parse(request.init.body as string).payload);
    expect(payloads).toEqual([
      expect.objectContaining({ kind: 'conversation', lifecycle: 'membership-added', conversationId: 'chat:room' }),
      expect.objectContaining({ kind: 'conversation', lifecycle: 'membership-removed', conversationId: 'chat:room' }),
    ]);
  });

  it('fails closed and visibly when a real persisted message has no source account join', async () => {
    const { hooks: sourceHooks, failures } = hooks();
    const chat: any = { async _persistMessage(_message: unknown) {}, membershipStore: { listMembers: async () => [] } };
    sourceHooks.attachChatService(chat);
    await chat._persistMessage({ id: 'm-2', channel: 'chat:room', userId: 'unmapped', timestamp: '2026-09-19T15:00:00.000Z', message: 'private' });
    expect(failures).toEqual(['source-identity-unmapped']);
  });

  it('does not turn server membership notices into duplicate human contributions', async () => {
    const { hooks: sourceHooks, requests, failures } = hooks();
    await sourceHooks.onConversationMessage({
      id: 'system-1', clientId: 'client-1', userId: 'user-1', channel: 'chat:room', timestamp: '2026-09-19T15:00:00.000Z',
      message: 'user-1 added user-2', metadata: { system: true, kind: 'membership' },
    });
    expect(requests).toHaveLength(0);
    expect(failures).toHaveLength(0);
  });
});
