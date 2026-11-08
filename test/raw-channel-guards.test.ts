import { guardActivityService, guardChannelActions, guardCrdtChannelBinding, guardSocialService, webhookSecretMode, browserChannelDenial, guardRoomIdentity } from '../src/realtime-fanout/raw-channel-guards';

// Loop 29c / NFR #176: the library's social and activity services subscribed
// any channelId straight on the router. They now pass the `subscribe`
// multiplexer's gate (doc-work refusal, document:read, channel permission).

const quiet = { info() {}, warn() {}, debug() {}, error() {} };

function fake(users: Record<string, any>) {
  const inner = jest.fn(async () => {});
  const errors: Array<{ clientId: string; message: string; code?: string }> = [];
  const service: any = {
    messageRouter: { getClientData: (id: string) => ({ userContext: users[id] }) },
    logger: quiet,
    metricsCollector: null,
    sendError: (clientId: string, message: string, code?: string) => { errors.push({ clientId, message, code }); },
    handleAction: inner,
  };
  return { service, inner, errors };
}

const users = {
  alice: { userId: 'alice', orgId: 'org-a', channels: ['room:team'] },
  anon: undefined,
};

describe('social / activity raw subscribe — NFR #176', () => {
  it('social.subscribe: a permitted channel reaches the library; a DM, a doc-work or another org channel does not', async () => {
    const f = fake(users);
    const social = guardSocialService(f.service);
    await social.handleAction('alice', 'subscribe', { channelId: 'room:team' });
    expect(f.inner).toHaveBeenCalledTimes(1);
    for (const channelId of ['chat:dm:bob:carol', 'doc-work:doc-1', 'org:org-b:general']) {
      await social.handleAction('alice', 'subscribe', { channelId });
    }
    await social.handleAction('anon', 'subscribe', { channelId: 'room:team' });
    expect(f.inner).toHaveBeenCalledTimes(1);
    expect(f.errors.length).toBe(4);
    // unsubscribe is never gated
    await social.handleAction('alice', 'unsubscribe', { channelId: 'chat:dm:bob:carol' });
    expect(f.inner).toHaveBeenCalledTimes(2);
  });

  it('activity: the broadcast feed as before; other channels gated; history only for the broadcast feed', async () => {
    const f = fake(users);
    const activity = guardActivityService(f.service);
    await activity.handleAction('alice', 'subscribe', { channelId: 'activity:broadcast' });
    await activity.handleAction('alice', 'getHistory', { channelId: 'activity:broadcast', limit: 10 });
    await activity.handleAction('alice', 'getHistory', { limit: 10 });
    expect(f.inner).toHaveBeenCalledTimes(3);
    await activity.handleAction('alice', 'subscribe', { channelId: 'chat:dm:bob:carol' });
    await activity.handleAction('alice', 'getHistory', { channelId: 'chat:dm:bob:carol' });
    await activity.handleAction('anon', 'subscribe', { channelId: 'room:team' });
    expect(f.inner).toHaveBeenCalledTimes(3);
    expect(f.errors.map((e) => e.clientId)).toEqual(['alice', 'alice', 'anon']);
  });
});

describe('channel actions that skipped the library authz hook — NFR #176', () => {
  it('chat.history / members / receipts / addMembers, cursor.update / get, reaction.send run the channel check first', async () => {
    for (const actions of [['history', 'members', 'receipts', 'addMembers'], ['update', 'get'], ['send']]) {
      const f = fake(users);
      const svc = guardChannelActions(f.service, actions);
      for (const action of actions) await svc.handleAction('alice', action, { channel: 'room:team' });
      expect(f.inner).toHaveBeenCalledTimes(actions.length);
      for (const action of actions) await svc.handleAction('alice', action, { channel: 'org:org-b:general' });
      for (const action of actions) await svc.handleAction('anon', action, { channel: 'room:team' });
      expect(f.inner).toHaveBeenCalledTimes(actions.length);
      expect(f.errors.length).toBe(actions.length * 2);
      // an ungated action (e.g. chat.send, which checks subscription itself) passes through
      await svc.handleAction('alice', 'typing', { channel: 'org:org-b:general' });
      expect(f.inner).toHaveBeenCalledTimes(actions.length + 1);
    }
  });

  it('crdt: a documentId and a channel naming different documents are refused; channel alone passes to the policy', async () => {
    const f = fake(users);
    const crdt = guardCrdtChannelBinding(f.service);
    for (const action of ['restoreSnapshot', 'clearDocument', 'saveVersion', 'seedDocument']) {
      await crdt.handleAction('alice', action, { documentId: 'mine', channel: 'doc:theirs' });
    }
    expect(f.inner).not.toHaveBeenCalled();
    expect(f.errors.length).toBe(4);
    await crdt.handleAction('alice', 'restoreSnapshot', { documentId: 'mine', channel: 'doc:mine', timestamp: 1 });
    await crdt.handleAction('alice', 'clearDocument', { channel: 'doc:mine' });
    expect(f.inner).toHaveBeenCalledTimes(2);
  });
});

describe('gateway pipeline webhook secret — NFR #176', () => {
  it('verifies with a secret, is open only in explicit dev mode, and refuses otherwise', () => {
    expect(webhookSecretMode({ PIPELINE_WEBHOOK_SECRET: 's' })).toBe('verify');
    const dev = { INSECURE_DEV_MODE: 'true' };
    expect(webhookSecretMode({ ...dev, SERVICE_AUTH_DEV_OPEN: 'true' })).toBe('dev-open');
    expect(webhookSecretMode({ ...dev, SKIP_AUTH: 'true' })).toBe('dev-open');
    // the shortcuts alone (no INSECURE_DEV_MODE) open nothing
    expect(webhookSecretMode({ SERVICE_AUTH_DEV_OPEN: 'true' })).toBe('refuse');
    expect(webhookSecretMode({ SKIP_AUTH: 'true' })).toBe('refuse');
    expect(webhookSecretMode({})).toBe('refuse');
    expect(webhookSecretMode({ PIPELINE_WEBHOOK_SECRET: '', SKIP_AUTH: 'false' })).toBe('refuse');
  });
});

describe('browser HTTP channel routes (chat history, pins, presence snapshot) — NFR #176', () => {
  it('a granted channel passes; another org channel and no user are refused', () => {
    expect(browserChannelDenial(users.alice, 'room:team', quiet)).toBeNull();
    expect(browserChannelDenial(users.alice, 'org:org-b:general', quiet)).toEqual(expect.any(String));
    expect(browserChannelDenial(undefined, 'room:team', quiet)).toEqual(expect.any(String));
  });
});

describe('room.join / room.leave identity — NFR #176', () => {
  it('with real auth a payload userId is replaced by the socket identity; under SKIP_AUTH the hint stays', async () => {
    const f = fake(users);
    const room = guardRoomIdentity(f.service, {});
    await room.handleAction('alice', 'join', { slug: 's', userId: 'bob', displayName: 'Bob' });
    await room.handleAction('alice', 'leave', { slug: 's', userId: 'bob' });
    await room.handleAction('alice', 'join', { slug: 's' });
    expect(f.inner.mock.calls.map((c: any[]) => c[2].userId)).toEqual(['alice', 'alice', undefined]);
    const dev = fake(users);
    await guardRoomIdentity(dev.service, { SKIP_AUTH: 'true', INSECURE_DEV_MODE: 'true' }).handleAction('alice', 'join', { slug: 's', userId: 'hank' });
    expect((dev.inner.mock.calls[0] as any[])[2].userId).toBe('hank');
    // SKIP_AUTH without the flag is ignored: the socket identity wins
    const flagless = fake(users);
    await guardRoomIdentity(flagless.service, { SKIP_AUTH: 'true' }).handleAction('alice', 'join', { slug: 's', userId: 'hank' });
    expect((flagless.inner.mock.calls[0] as any[])[2].userId).toBe('alice');
  });
});
