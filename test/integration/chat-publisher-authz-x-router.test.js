// test/integration/chat-publisher-authz-x-router.test.js
//
// M3 gaps #9 + #10 — end-to-end seam: the REAL @connorhoehn/realtime-modules
// ChatService composed with the REAL gateway MessageRouter, proving the
// cross-repo wire-authz contract holds.
//
// Gap #9 (serious): chat sends bypassed publisher authz. The router's
//   publisher-authz check (control-plane CRD publisher role restrictions ->
//   AUTHZ_CHANNEL_DENIED) only ran when a publisher identity was present.
//   ChatService.handleSendMessage deliberately omits excludeClientId so the
//   sender gets their own echo, so the check never fired for chat. The fix:
//   ChatService passes the sender as the router's explicit `publisherClientId`
//   option; the router enforces authz on that, independent of echo.
//
// Gap #10: handleJoinChannel ignored subscribeToChannel's `false` return,
//   acking {type:'chat',action:'joined'} on a denied subscribe.
//
// These run against the INSTALLED realtime-modules dist (re-pinned to 0.15.1)
// so a stale install or a regressed router both surface here.

'use strict';

const EventEmitter = require('events');
const MessageRouter = require('../../src/core/message-router');
const { ChatService } = require('@connorhoehn/realtime-modules/chat');

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

class NoopLogger {
  debug() {} info() {} warn() {} error() {}
}

function makeNodeManager() {
  const channelToClients = new Map();
  return {
    nodeId: 'node-test',
    channelToClients,
    registerClient: jest.fn(),
    unregisterClient: jest.fn().mockResolvedValue(undefined),
    subscribeClientToChannel: jest.fn(async (clientId, channel) => {
      if (!channelToClients.has(channel)) channelToClients.set(channel, new Set());
      channelToClients.get(channel).add(clientId);
    }),
    unsubscribeClientFromChannel: jest.fn(async (clientId, channel) => {
      channelToClients.get(channel)?.delete(clientId);
    }),
    getClientsForChannel: jest.fn((channel) => channelToClients.get(channel) || new Set()),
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

/**
 * Wire a real MessageRouter + real ChatService. Returns the router, the
 * service, and per-client `sent` frame buffers (decoded JSON) so callers
 * can assert on exactly what each socket received.
 */
function makeStack() {
  const router = new MessageRouter(makeNodeManager(), makeRedis(), makeRedis(), new NoopLogger());
  // N=1 single-node delivery: force the local-broadcast fan-out path so the
  // router delivers to locally-subscribed sockets directly instead of relying
  // on a Redis pub/sub loopback (which the fake EventEmitter clients don't
  // simulate). This is the exact path a single-node gateway with Redis down
  // takes; authz + echo semantics are identical to the Redis path.
  router.redisAvailable = false;
  // ChatService's authz hook is the JOIN-time gate; the SEND-time publisher
  // gate is the router's CRD enforcement, which is what gap #9 exercises.
  const service = new ChatService({ messageRouter: router, logger: new NoopLogger() });
  const buffers = new Map(); // clientId -> decoded frames

  function connect(clientId, roles) {
    const frames = [];
    buffers.set(clientId, frames);
    const ws = { readyState: 1, send: (data) => frames.push(JSON.parse(data)) };
    // The router's checkChannel (0.2.3) admits a channel through the JWT
    // claim; these sockets hold the test channels, so only the CRD
    // publisher/subscriber roles under test decide.
    const channels = ['chat:locked', 'chat:open', 'chat:adminonly'];
    router.registerLocalClient(clientId, ws, { userContext: { userId: `user-${clientId}`, roles, isAdmin: false, channels } });
  }

  return { router, service, buffers, connect };
}

function framesOf(buffers, clientId) {
  return buffers.get(clientId) || [];
}
function authzDenials(frames) {
  return frames.filter((f) => f.code === 'AUTHZ_CHANNEL_DENIED');
}
function chatMessages(frames) {
  return frames.filter((f) => f.type === 'chat' && f.action === 'message');
}

// ---------------------------------------------------------------------------
// Gap #9 — publisher authz is enforced for chat sends
// ---------------------------------------------------------------------------

describe('chat send x router publisher authz (M3 gap #9)', () => {
  it('publisher-restricted channel REJECTS a chat send with AUTHZ_CHANNEL_DENIED', async () => {
    const { router, service, buffers, connect } = makeStack();
    // Channel restricts publishers to role:admin; sender is role:user.
    router.registerChannelConfig({
      name: 'chat:locked',
      enabled: true,
      persistence: 'none',
      permissions: { publishers: ['admin'], subscribers: [] },
    });
    connect('sender', ['user']);
    connect('listener', ['user']);

    await service.handleJoinChannel('sender', { channel: 'chat:locked' });
    await service.handleJoinChannel('listener', { channel: 'chat:locked' });
    // Clear join-phase frames so we only assert on the send phase.
    buffers.get('sender').length = 0;
    buffers.get('listener').length = 0;

    await service.handleSendMessage('sender', { channel: 'chat:locked', message: 'secret' });

    // The sender is told it was denied...
    expect(authzDenials(framesOf(buffers, 'sender'))).toHaveLength(1);
    // ...and crucially the broadcast NEVER reached other subscribers — the
    // bypass that gap #9 described is closed.
    expect(chatMessages(framesOf(buffers, 'listener'))).toHaveLength(0);
    expect(chatMessages(framesOf(buffers, 'sender'))).toHaveLength(0);
  });

  it('permitted publisher: send goes through AND the sender still gets the echo', async () => {
    const { service, buffers, connect } = makeStack();
    // No CRD restriction → open publish; verifies echo semantics are intact.
    connect('sender', ['user']);
    connect('listener', ['user']);
    await service.handleJoinChannel('sender', { channel: 'chat:open' });
    await service.handleJoinChannel('listener', { channel: 'chat:open' });
    buffers.get('sender').length = 0;
    buffers.get('listener').length = 0;

    await service.handleSendMessage('sender', { channel: 'chat:open', message: 'hi all' });

    // Sender-echo: the sender receives their own broadcast (NOT excluded).
    expect(chatMessages(framesOf(buffers, 'sender'))).toHaveLength(1);
    // And the other subscriber receives it too.
    expect(chatMessages(framesOf(buffers, 'listener'))).toHaveLength(1);
    // No authz denial on the open channel.
    expect(authzDenials(framesOf(buffers, 'sender'))).toHaveLength(0);
  });

  it('admin publisher on a restricted channel: send goes through with echo', async () => {
    const { router, service, buffers, connect } = makeStack();
    router.registerChannelConfig({
      name: 'chat:locked',
      enabled: true,
      persistence: 'none',
      permissions: { publishers: ['admin'], subscribers: [] },
    });
    connect('boss', ['admin']);
    await service.handleJoinChannel('boss', { channel: 'chat:locked' });
    buffers.get('boss').length = 0;

    await service.handleSendMessage('boss', { channel: 'chat:locked', message: 'announcement' });

    expect(authzDenials(framesOf(buffers, 'boss'))).toHaveLength(0);
    expect(chatMessages(framesOf(buffers, 'boss'))).toHaveLength(1); // echo
  });
});

// ---------------------------------------------------------------------------
// Gap #10 — join honours the router's subscribe denial
// ---------------------------------------------------------------------------

describe('chat join x router subscribe authz (M3 gap #10)', () => {
  it('subscribe denied by CRD → NO joined ack (only AUTHZ_CHANNEL_DENIED)', async () => {
    const { router, service, buffers, connect } = makeStack();
    router.registerChannelConfig({
      name: 'chat:adminonly',
      enabled: true,
      persistence: 'none',
      permissions: { publishers: [], subscribers: ['admin'] },
    });
    connect('intruder', ['user']);

    await service.handleJoinChannel('intruder', { channel: 'chat:adminonly' });

    const frames = framesOf(buffers, 'intruder');
    // Router emitted the denial...
    expect(authzDenials(frames)).toHaveLength(1);
    // ...and ChatService sent NO joined ack (the bug acked anyway).
    expect(frames.filter((f) => f.type === 'chat' && f.action === 'joined')).toHaveLength(0);
    // ...and registered no local subscription, so a follow-up send is rejected
    // with the "must join" guard rather than silently broadcasting.
    await service.handleSendMessage('intruder', { channel: 'chat:adminonly', message: 'x' });
    expect(chatMessages(frames)).toHaveLength(0);
  });

  it('subscribe permitted → joined ack present', async () => {
    const { router, service, buffers, connect } = makeStack();
    router.registerChannelConfig({
      name: 'chat:adminonly',
      enabled: true,
      persistence: 'none',
      permissions: { publishers: [], subscribers: ['admin'] },
    });
    connect('boss', ['admin']);

    await service.handleJoinChannel('boss', { channel: 'chat:adminonly' });

    const frames = framesOf(buffers, 'boss');
    expect(authzDenials(frames)).toHaveLength(0);
    expect(frames.filter((f) => f.type === 'chat' && f.action === 'joined')).toHaveLength(1);
  });
});
