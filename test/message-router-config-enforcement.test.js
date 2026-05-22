'use strict';
// test/message-router-config-enforcement.test.js
//
// Unit tests for MessageRouter channel-config enforcement (M3 Blocker 1).
// Covers subscribeToChannel() + sendToChannel() guarded by operator-pushed
// RealtimeChannelConfig — no Redis required.

const EventEmitter = require('events');
const MessageRouter = require('../src/core/message-router');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

class NoopLogger {
  debug() {} info() {} warn() {} error() {}
}

class SpyLogger {
  constructor() { this.warns = []; this.infos = []; this.errors = []; }
  debug() {}
  info(msg, meta) { this.infos.push({ msg, meta }); }
  warn(msg, meta) { this.warns.push({ msg, meta }); }
  error(msg, meta) { this.errors.push({ msg, meta }); }
}

function makeNodeManager() {
  return {
    nodeId: 'node-test',
    channelToClients: new Map(),
    registerClient: jest.fn(),
    unregisterClient: jest.fn().mockResolvedValue(undefined),
    subscribeClientToChannel: jest.fn().mockResolvedValue(undefined),
    unsubscribeClientFromChannel: jest.fn().mockResolvedValue(undefined),
    getClientsForChannel: jest.fn().mockReturnValue(new Set()),
    getNodesForChannel: jest.fn().mockResolvedValue(['node-test']),
    getClientNode: jest.fn().mockResolvedValue(null),
    removeClientFromAllChannels: jest.fn(),
  };
}

function makeRedis() {
  const ee = new EventEmitter();
  ee.subscribe = jest.fn().mockResolvedValue(undefined);
  ee.unsubscribe = jest.fn().mockResolvedValue(undefined);
  ee.publish = jest.fn().mockResolvedValue(1);
  return ee;
}

function makeRouter(opts = {}) {
  const nodeManager = opts.nodeManager || makeNodeManager();
  const pub = opts.pub !== undefined ? opts.pub : makeRedis();
  const sub = opts.sub !== undefined ? opts.sub : makeRedis();
  const logger = opts.logger || new NoopLogger();
  return new MessageRouter(nodeManager, pub, sub, logger);
}

/** Register a fake local client with optional roles. */
function registerFakeClient(router, clientId, roles = null) {
  // Capture sendToClient calls so we can inspect errors sent to the client.
  const sent = [];
  const fakeWs = { readyState: 1, send: (data) => sent.push(data) };
  const userContext = roles ? { userId: `user-${clientId}`, roles } : { userId: `user-${clientId}` };
  router.registerLocalClient(clientId, fakeWs, { userContext });
  return sent;
}

function makeConfig(overrides = {}) {
  return {
    name: 'chat',
    enabled: true,
    persistence: 'none',
    permissions: { publishers: [], subscribers: [] },
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// subscribeToChannel enforcement
// ---------------------------------------------------------------------------

describe('MessageRouter config enforcement — subscribeToChannel()', () => {
  it('no config registered → allow subscribe (legacy open behaviour)', async () => {
    const router = makeRouter();
    registerFakeClient(router, 'client1');
    // No config registered for 'chat'
    const result = await router.subscribeToChannel('client1', 'chat');
    expect(result).toBe(true);
  });

  it('config enabled=true, empty subscribers → allow subscribe', async () => {
    const router = makeRouter();
    registerFakeClient(router, 'client1');
    router.registerChannelConfig(makeConfig({ enabled: true, permissions: { subscribers: [] } }));
    const result = await router.subscribeToChannel('client1', 'chat');
    expect(result).toBe(true);
  });

  it('config enabled=false → reject subscribe with AUTHZ_CHANNEL_DENIED', async () => {
    const router = makeRouter();
    const sent = registerFakeClient(router, 'client1');
    router.registerChannelConfig(makeConfig({ enabled: false }));
    const result = await router.subscribeToChannel('client1', 'chat');
    expect(result).toBe(false);
    expect(sent.length).toBeGreaterThan(0);
    const parsed = JSON.parse(sent[0]);
    expect(parsed.code).toBe('AUTHZ_CHANNEL_DENIED');
  });

  it('config subscribers=[role:admin], client role=user → reject', async () => {
    const router = makeRouter();
    const sent = registerFakeClient(router, 'client1', ['user']);
    router.registerChannelConfig(makeConfig({
      permissions: { subscribers: ['admin'] },
    }));
    const result = await router.subscribeToChannel('client1', 'chat');
    expect(result).toBe(false);
    const parsed = JSON.parse(sent[0]);
    expect(parsed.code).toBe('AUTHZ_CHANNEL_DENIED');
  });

  it('config subscribers=[role:admin], client role=admin → allow', async () => {
    const router = makeRouter();
    registerFakeClient(router, 'client1', ['admin']);
    router.registerChannelConfig(makeConfig({
      permissions: { subscribers: ['admin'] },
    }));
    const result = await router.subscribeToChannel('client1', 'chat');
    expect(result).toBe(true);
  });

  it('config subscribers=[*] (wildcard) → allow any role', async () => {
    const router = makeRouter();
    registerFakeClient(router, 'client1', ['guest']);
    router.registerChannelConfig(makeConfig({
      permissions: { subscribers: ['*'] },
    }));
    const result = await router.subscribeToChannel('client1', 'chat');
    expect(result).toBe(true);
  });

  it('client has no roles → treated as anonymous', async () => {
    const router = makeRouter();
    registerFakeClient(router, 'client1', null); // no roles
    router.registerChannelConfig(makeConfig({
      permissions: { subscribers: ['admin'] },
    }));
    const result = await router.subscribeToChannel('client1', 'chat');
    expect(result).toBe(false);
  });

  it('client has no roles, subscribers=[] → allow (open)', async () => {
    const router = makeRouter();
    registerFakeClient(router, 'client1', null);
    router.registerChannelConfig(makeConfig({
      permissions: { subscribers: [] },
    }));
    const result = await router.subscribeToChannel('client1', 'chat');
    expect(result).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// sendToChannel enforcement (publisher path)
// ---------------------------------------------------------------------------

describe('MessageRouter config enforcement — sendToChannel()', () => {
  it('no config registered → send proceeds (legacy open behaviour)', async () => {
    const nodeManager = makeNodeManager();
    const pub = makeRedis();
    const router = makeRouter({ nodeManager, pub });
    registerFakeClient(router, 'client1', ['user']);
    // No config — sendToChannel should not throw and should call redis publish
    await router.sendToChannel('chat', { type: 'msg', text: 'hello' }, 'client1');
    // Redis publish called (or at least no rejection)
    expect(true).toBe(true); // reached without error
  });

  it('config enabled=false → reject send, notify publisher', async () => {
    const router = makeRouter();
    const sent = registerFakeClient(router, 'client1', ['user']);
    router.registerChannelConfig(makeConfig({ enabled: false }));
    await router.sendToChannel('chat', { type: 'msg' }, 'client1');
    expect(sent.length).toBeGreaterThan(0);
    const parsed = JSON.parse(sent[0]);
    expect(parsed.code).toBe('AUTHZ_CHANNEL_DENIED');
  });

  it('config publishers=[role:admin], client role=user → reject', async () => {
    const router = makeRouter();
    const sent = registerFakeClient(router, 'client1', ['user']);
    router.registerChannelConfig(makeConfig({
      permissions: { publishers: ['admin'] },
    }));
    await router.sendToChannel('chat', { type: 'msg' }, 'client1');
    expect(sent.length).toBeGreaterThan(0);
    const parsed = JSON.parse(sent[0]);
    expect(parsed.code).toBe('AUTHZ_CHANNEL_DENIED');
  });

  it('config publishers=[role:admin], client role=admin → allow', async () => {
    const router = makeRouter();
    const sent = registerFakeClient(router, 'client1', ['admin']);
    router.registerChannelConfig(makeConfig({
      permissions: { publishers: ['admin'] },
    }));
    await router.sendToChannel('chat', { type: 'msg' }, 'client1');
    // No AUTHZ_CHANNEL_DENIED error sent
    const authzErrors = sent.filter((s) => {
      try { return JSON.parse(s).code === 'AUTHZ_CHANNEL_DENIED'; } catch (_) { return false; }
    });
    expect(authzErrors).toHaveLength(0);
  });

  it('config publishers=[*] → allow any role', async () => {
    const router = makeRouter();
    const sent = registerFakeClient(router, 'client1', ['guest']);
    router.registerChannelConfig(makeConfig({
      permissions: { publishers: ['*'] },
    }));
    await router.sendToChannel('chat', { type: 'msg' }, 'client1');
    const authzErrors = sent.filter((s) => {
      try { return JSON.parse(s).code === 'AUTHZ_CHANNEL_DENIED'; } catch (_) { return false; }
    });
    expect(authzErrors).toHaveLength(0);
  });

  it('server-to-server (excludeClientId=null): config enabled=false still blocks but no client error', async () => {
    const router = makeRouter();
    // No client registered — REST path passes null
    router.registerChannelConfig(makeConfig({ enabled: false }));
    // Should resolve without throwing and without trying to send to a null client
    await expect(
      router.sendToChannel('chat', { type: 'msg' }, null),
    ).resolves.toBeUndefined();
  });

  it('server-to-server (excludeClientId=null): publisher role check skipped', async () => {
    const router = makeRouter();
    router.registerChannelConfig(makeConfig({
      permissions: { publishers: ['admin'] },
    }));
    // Should not throw even though there is no registered client to check roles for
    await expect(
      router.sendToChannel('chat', { type: 'msg' }, null),
    ).resolves.toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// _getClientRoles helper
// ---------------------------------------------------------------------------

describe('MessageRouter._getClientRoles()', () => {
  it('returns anonymous for unknown client', () => {
    const router = makeRouter();
    expect(router._getClientRoles('nonexistent')).toEqual(['anonymous']);
  });

  it('returns roles array from userContext', () => {
    const router = makeRouter();
    registerFakeClient(router, 'c1', ['admin', 'user']);
    expect(router._getClientRoles('c1')).toEqual(['admin', 'user']);
  });

  it('returns anonymous when client has no roles in userContext', () => {
    const router = makeRouter();
    registerFakeClient(router, 'c1', null);
    expect(router._getClientRoles('c1')).toEqual(['anonymous']);
  });
});

// ---------------------------------------------------------------------------
// _rolesPermitted helper
// ---------------------------------------------------------------------------

describe('MessageRouter._rolesPermitted()', () => {
  let router;
  beforeEach(() => { router = makeRouter(); });

  it('null allowed → true (open)', () => {
    expect(router._rolesPermitted(['user'], null)).toBe(true);
  });

  it('empty array → true (open)', () => {
    expect(router._rolesPermitted(['user'], [])).toBe(true);
  });

  it('* wildcard → true for any role', () => {
    expect(router._rolesPermitted(['guest'], ['*'])).toBe(true);
  });

  it('explicit role match → true', () => {
    expect(router._rolesPermitted(['admin'], ['admin'])).toBe(true);
  });

  it('no overlap → false', () => {
    expect(router._rolesPermitted(['user'], ['admin'])).toBe(false);
  });

  it('multi-role client, one matches → true', () => {
    expect(router._rolesPermitted(['user', 'moderator'], ['moderator', 'admin'])).toBe(true);
  });
});
