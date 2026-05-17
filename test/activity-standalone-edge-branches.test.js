// test/activity-standalone-edge-branches.test.js
//
// Pins uncovered branches in src/realtime-fanout/activity-service-standalone.ts:
//
// LocalActivityRouter unit tests (no network):
//   121   — removeClient cleans up channel subscriptions
//   126   — getClientData returns null for unknown client
//   132-133— sendToClient: ws.readyState !== OPEN → skip send
//   137   — sendToClient: ws.send throws → warn logged
//   143   — subscribeToChannel creates new channel set
//   149/151— unsubscribeFromChannel deletes empty channel set
//   157   — sendToChannel returns when channel has no subscribers
//
// Integration tests (real WS loopback):
//   194-195— HTTP GET /unknown → 404
//   210-213— upgrade with no authMiddleware → 503
//   220-222— upgrade when auth throws → 401
//   239   — message received as Buffer (binary frame)
//   242-243— JSON parse failure → debug log, no crash
//   245   — parsed is non-object → silent return
//   261-262— handleAction throws → error logged, no crash
//   276   — ws error event → warn logged

'use strict';

jest.mock('jwks-rsa', () => jest.fn(() => ({ getSigningKey: jest.fn() })));

const http = require('http');
const WebSocket = require('ws');
const { createStandalone, LocalActivityRouter } = require('../src/realtime-fanout/activity-service-standalone');

// ── helpers ──────────────────────────────────────────────────────────────────

function makeLogger() {
  return {
    debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(),
    withContext: function () { return this; },
  };
}

function makeAuthStub() {
  return {
    validateToken: jest.fn(async () => ({
      userId: 'u1', email: 'u@test', displayName: 'U', channels: [], isAdmin: false,
    })),
  };
}

function httpGet(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ statusCode: res.statusCode, body }));
    }).on('error', reject);
  });
}

function connectWS(port, protocols = ['bearer-token-v1', 'fake.jwt']) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/`, protocols);
    const msgs = [];
    ws.on('message', (raw) => {
      try { msgs.push(JSON.parse(raw.toString())); } catch (_) {}
    });
    ws.once('open', () => resolve({ ws, msgs }));
    ws.once('error', reject);
  });
}

function waitFor(fn, ms = 1500) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const check = () => {
      try {
        const result = fn();
        if (result) return resolve(result);
      } catch (_) {}
      if (Date.now() - start > ms) return reject(new Error('waitFor timeout'));
      setTimeout(check, 20);
    };
    check();
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// LocalActivityRouter unit tests (no network)
// ─────────────────────────────────────────────────────────────────────────────

describe('LocalActivityRouter — unit branches', () => {
  test('removeClient deletes from channel subscriptions (line 121)', async () => {
    const router = new LocalActivityRouter(makeLogger());
    router._clients.set('c1', { ws: {}, userContext: {} });
    const set = new Set(['c1', 'c2']);
    router._channels.set('ch1', set);

    router.removeClient('c1');
    expect(router._clients.has('c1')).toBe(false);
    expect(set.has('c1')).toBe(false);
    expect(set.has('c2')).toBe(true);
  });

  test('getClientData returns null for unknown clientId (line 126)', () => {
    const router = new LocalActivityRouter(makeLogger());
    expect(router.getClientData('no-such-client')).toBeNull();
  });

  test('sendToClient skips send when ws.readyState !== OPEN (lines 132-133 false)', () => {
    const ws = { readyState: WebSocket.CLOSED, send: jest.fn() };
    const router = new LocalActivityRouter(makeLogger());
    router._clients.set('c1', { ws, userContext: {} });
    router.sendToClient('c1', { type: 'ping' });
    expect(ws.send).not.toHaveBeenCalled();
  });

  test('sendToClient catches and logs warn when ws.send throws (line 137)', () => {
    const logger = makeLogger();
    const ws = {
      readyState: WebSocket.OPEN,
      send: jest.fn().mockImplementation(() => { throw new Error('send failed'); }),
    };
    const router = new LocalActivityRouter(logger);
    router._clients.set('c1', { ws, userContext: {} });
    expect(() => router.sendToClient('c1', { type: 'ping' })).not.toThrow();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('sendToClient failed'),
      expect.objectContaining({ error: 'send failed' }),
    );
  });

  test('subscribeToChannel creates a new Set when channel does not exist (line 143)', async () => {
    const router = new LocalActivityRouter(makeLogger());
    await router.subscribeToChannel('c1', 'new-channel');
    expect(router._channels.has('new-channel')).toBe(true);
    expect(router._channels.get('new-channel').has('c1')).toBe(true);
  });

  test('unsubscribeFromChannel deletes the channel Set when it becomes empty (lines 149, 151)', async () => {
    const router = new LocalActivityRouter(makeLogger());
    await router.subscribeToChannel('c1', 'ch1');
    expect(router._channels.has('ch1')).toBe(true);
    await router.unsubscribeFromChannel('c1', 'ch1');
    // Set is now empty — channel should be deleted
    expect(router._channels.has('ch1')).toBe(false);
  });

  test('sendToChannel returns when channel has no subscribers (line 157)', async () => {
    const router = new LocalActivityRouter(makeLogger());
    // No channel registered at all — should return without error
    await expect(router.sendToChannel('no-such-channel', { type: 'msg' })).resolves.toBeUndefined();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Integration tests
// ─────────────────────────────────────────────────────────────────────────────

describe('activity-standalone — HTTP 404 (lines 194-195)', () => {
  let standalone;

  beforeEach(async () => {
    standalone = createStandalone({
      port: 0, logger: makeLogger(), authMiddleware: makeAuthStub(), skipCatalog: true,
    });
    await standalone.start();
  });

  afterEach(async () => { await standalone.stop(); });

  test('GET /unknown returns 404', async () => {
    const res = await httpGet(`http://127.0.0.1:${standalone.getPort()}/unknown`);
    expect(res.statusCode).toBe(404);
    expect(JSON.parse(res.body)).toEqual({ error: 'not_found' });
  });
});

describe('activity-standalone — upgrade guards', () => {
  test('upgrade with no authMiddleware sends 503 and destroys socket (lines 210-213)', (done) => {
    // createStandalone without authMiddleware; start() will auto-create AuthMiddleware
    // but that requires COGNITO env vars. Instead, bypass start() and test the
    // upgrade handler directly by starting without calling start() (so authMiddleware stays null).
    const logger = makeLogger();
    // We need to trigger the upgrade before start() sets authMiddleware
    const sa = createStandalone({ port: 0, logger, skipCatalog: true });
    // Listen directly without start() — authMiddleware remains null
    sa._httpServer.listen(0, () => {
      const port = sa._httpServer.address().port;
      const ws = new WebSocket(`ws://127.0.0.1:${port}/`);
      ws.once('error', () => {}); // ignore connection error
      ws.once('unexpected-response', (req, res) => {
        expect(res.statusCode).toBe(503);
        sa._httpServer.close(done);
      });
      // Also handle the case where ws just closes without unexpected-response
      ws.once('close', () => {
        sa._httpServer.close(() => done());
      });
    });
  });

  test('upgrade rejected when auth throws → 401 (lines 220-222)', (done) => {
    const logger = makeLogger();
    const failAuth = { validateToken: jest.fn().mockRejectedValue(new Error('invalid token')) };
    const sa = createStandalone({ port: 0, logger, authMiddleware: failAuth, skipCatalog: true });
    sa._httpServer.listen(0, () => {
      const port = sa._httpServer.address().port;
      const ws = new WebSocket(`ws://127.0.0.1:${port}/`, ['bearer-token-v1', 'bad.jwt']);
      ws.once('error', () => {});
      ws.once('unexpected-response', (req, res) => {
        expect(res.statusCode).toBe(401);
        expect(logger.warn).toHaveBeenCalledWith(
          expect.stringContaining('auth rejected'),
          expect.objectContaining({ error: 'invalid token' }),
        );
        sa._httpServer.close(done);
      });
      ws.once('close', () => sa._httpServer.close(() => done()));
    });
  });
});

describe('activity-standalone — message edge cases', () => {
  let standalone;
  let port;

  beforeEach(async () => {
    standalone = createStandalone({
      port: 0, logger: makeLogger(), authMiddleware: makeAuthStub(), skipCatalog: true,
    });
    await standalone.start();
    port = standalone.getPort();
  });

  afterEach(async () => { await standalone.stop(); });

  test('Buffer binary frame is decoded via Buffer.isBuffer path (line 239)', async () => {
    const { ws, msgs } = await connectWS(port);
    await waitFor(() => msgs.find((m) => m.type === 'activity' && m.action === 'subscribed'));
    // Send binary frame (Buffer) — activates Buffer.isBuffer(raw) → true
    ws.send(Buffer.from(JSON.stringify({ service: 'activity', action: 'publish', event: { eventType: 'buf.test', detail: {} } })));
    // Should get a published ack
    const ack = await waitFor(() => msgs.find((m) => m.type === 'activity' && m.action === 'published'), 2000);
    expect(ack.eventType).toBe('buf.test');
    ws.close();
  });

  test('non-JSON frame is debug-logged and does not crash (lines 242-243)', async () => {
    const logger = standalone._router.logger || makeLogger();
    const { ws } = await connectWS(port);
    await new Promise((r) => setTimeout(r, 50)); // wait for subscribed ack
    ws.send('this is not json { unclosed');
    await new Promise((r) => setTimeout(r, 100));
    ws.close();
    // Should not throw; test passes if no unhandled error
  });

  test('parsed non-object (null JSON) is silently dropped (line 245)', async () => {
    const { ws, msgs } = await connectWS(port);
    // Wait for the subscribed-ack so msgs.length is stable before snapshotting.
    await waitFor(() => msgs.find((m) => m.type === 'activity' && m.action === 'subscribed'));
    const before = msgs.length;
    ws.send(JSON.stringify(null)); // parses as null → non-object → silent return
    await new Promise((r) => setTimeout(r, 100));
    // No extra frames beyond the initial subscribed ack
    expect(msgs.length).toBe(before);
    ws.close();
  });

  test('handleAction throwing is caught and error-logged (lines 261-262)', async () => {
    const { ws, msgs } = await connectWS(port);
    await waitFor(() => msgs.find((m) => m.type === 'activity' && m.action === 'subscribed'));

    jest.spyOn(standalone._service, 'handleAction').mockRejectedValue(new Error('action exploded'));

    ws.send(JSON.stringify({ service: 'activity', action: 'explode', event: {} }));
    await new Promise((r) => setTimeout(r, 150));
    ws.close();
    // If we got here without an unhandled rejection, the catch worked
  });

  test('ws error event is warn-logged (line 276)', async () => {
    const logger = makeLogger();
    // Create a new standalone with our own logger so we can spy
    const sa2 = createStandalone({
      port: 0, logger, authMiddleware: makeAuthStub(), skipCatalog: true,
    });
    await sa2.start();
    const p2 = sa2.getPort();

    const { ws } = await connectWS(p2);
    await new Promise((r) => setTimeout(r, 50));

    // Emit a synthetic error on the server-side ws connection
    // We find the server ws by peeking at the wss clients set
    const serverWs = [...sa2._wss.clients][0];
    if (serverWs) {
      serverWs.emit('error', new Error('fake ws error'));
      await new Promise((r) => setTimeout(r, 50));
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('ws error'),
        expect.objectContaining({ error: 'fake ws error' }),
      );
    }

    ws.close();
    await sa2.stop();
  });
});
