'use strict';
// test/control-plane/control-plane-subscriber.test.js
// Unit tests for GatewayControlPlane subscriber.
//
// We mock ControlPlaneChannel from distributed-core so tests are fully
// in-process (no Redis required).

jest.mock('distributed-core', () => {
  const instances = [];
  class MockControlPlaneChannel {
    constructor(opts) {
      this._opts = opts;
      this._started = false;
      this._stopped = false;
      this._subscriptions = [];
      this._patternSubscriptions = [];
      instances.push(this);
    }
    async start() { this._started = true; }
    async stop() { this._stopped = true; }
    async subscribe(topic, handler) {
      const sub = { topic, handler, unsubscribed: false };
      this._subscriptions.push(sub);
      return {
        unsubscribe: async () => { sub.unsubscribed = true; },
      };
    }
    async subscribePattern(pattern, handler) {
      const sub = { pattern, handler, unsubscribed: false };
      this._patternSubscriptions.push(sub);
      return {
        unsubscribe: async () => { sub.unsubscribed = true; },
      };
    }
  }
  MockControlPlaneChannel._instances = instances;
  return {
    ControlPlaneChannel: MockControlPlaneChannel,
  };
});

const { GatewayControlPlane } = require('../../src/control-plane/control-plane-subscriber');
const { ControlPlaneChannel } = require('distributed-core');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeLogger() {
  return {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  };
}

function makeMessageRouter() {
  return {
    registerChannelConfig: jest.fn(),
  };
}

function makePubSub() {
  return {}; // ControlPlaneChannel accepts any pubSub object (mocked above)
}

function makeOpts(overrides = {}) {
  return {
    pubSub: makePubSub(),
    nodeId: 'gw-node-1',
    messageRouter: makeMessageRouter(),
    logger: makeLogger(),
    ...overrides,
  };
}

// Get the latest ControlPlaneChannel instance (created in GatewayControlPlane constructor)
function lastCpcInstance() {
  const instances = ControlPlaneChannel._instances;
  return instances[instances.length - 1];
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('GatewayControlPlane', () => {
  beforeEach(() => {
    // Clear instances array before each test
    ControlPlaneChannel._instances.length = 0;
  });

  describe('start()', () => {
    it('calls channel.start() and registers 3 pattern subscriptions', async () => {
      const opts = makeOpts();
      const cp = new GatewayControlPlane(opts);
      await cp.start();

      const cpc = lastCpcInstance();
      expect(cpc._started).toBe(true);
      expect(cpc._patternSubscriptions).toHaveLength(3);
      const patterns = cpc._patternSubscriptions.map(s => s.pattern);
      expect(patterns).toContain('feature.realtime-channel.*');
      expect(patterns).toContain('feature.chat-room.*');
      expect(patterns).toContain('feature.presence-group.*');
    });

    it('does not use exact subscribe() — only subscribePattern()', async () => {
      const opts = makeOpts();
      const cp = new GatewayControlPlane(opts);
      await cp.start();

      const cpc = lastCpcInstance();
      expect(cpc._subscriptions).toHaveLength(0);
    });

    // ── RealtimeChannel handler ──

    it('RealtimeChannel handler calls messageRouter.registerChannelConfig with adapted config', async () => {
      const opts = makeOpts();
      const cp = new GatewayControlPlane(opts);
      await cp.start();

      const cpc = lastCpcInstance();
      const rcSub = cpc._patternSubscriptions.find(s => s.pattern === 'feature.realtime-channel.*');
      expect(rcSub).toBeDefined();

      const payload = {
        version: 1,
        channel: 'feature.realtime-channel.default.chat',
        config: {
          channelName: 'chat',
          permissions: { publishers: ['role:member'], subscribers: ['role:member'] },
          persistence: { backend: 'none' },
        },
        publishedAt: new Date().toISOString(),
        publisherNodeId: 'op-node-1',
      };

      const ack = await rcSub.handler(payload);

      expect(opts.messageRouter.registerChannelConfig).toHaveBeenCalledTimes(1);
      expect(opts.messageRouter.registerChannelConfig).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'chat',
          enabled: true,
          permissions: { publishers: ['role:member'], subscribers: ['role:member'] },
          persistence: 'none',
        }),
      );
      expect(ack.status).toBe('applied');
      expect(ack.channel).toBe(payload.channel);
      expect(ack.appliedVersion).toBe(1);
      expect(ack.subscriberNodeId).toBe('gw-node-1');
    });

    it('RealtimeChannel handler: on throw, returns ack with status=rejected', async () => {
      const opts = makeOpts();
      opts.messageRouter.registerChannelConfig.mockImplementation(() => {
        throw new Error('boom');
      });
      const cp = new GatewayControlPlane(opts);
      await cp.start();

      const cpc = lastCpcInstance();
      const rcSub = cpc._patternSubscriptions.find(s => s.pattern === 'feature.realtime-channel.*');

      const payload = {
        version: 2,
        channel: 'feature.realtime-channel.default.presence',
        config: { channelName: 'presence', permissions: {}, persistence: { backend: 'redis' } },
        publishedAt: new Date().toISOString(),
      };

      const ack = await rcSub.handler(payload);

      expect(ack.status).toBe('rejected');
      expect(ack.error).toBe('boom');
      expect(ack.appliedVersion).toBe(2);
      expect(opts.logger.error).toHaveBeenCalled();
    });

    // ── ChatRoom handler ──

    it('ChatRoom handler calls messageRouter.registerChannelConfig with adapted config', async () => {
      const opts = makeOpts();
      const cp = new GatewayControlPlane(opts);
      await cp.start();

      const cpc = lastCpcInstance();
      const crSub = cpc._patternSubscriptions.find(s => s.pattern === 'feature.chat-room.*');
      expect(crSub).toBeDefined();

      const payload = {
        version: 1,
        channel: 'feature.chat-room.orgiq.general',
        config: {
          channel: 'general',
          permissions: { publishers: ['role:member'], subscribers: ['role:member'] },
          persistence: { backend: 'ddb' },
          childRealtimeChannel: 'general-channel',
        },
        publishedAt: new Date().toISOString(),
        publisherNodeId: 'op-node-1',
      };

      const ack = await crSub.handler(payload);

      expect(opts.messageRouter.registerChannelConfig).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'general', enabled: true, persistence: 'ddb' }),
      );
      expect(ack.status).toBe('applied');
    });

    // ── PresenceGroup handler ──

    it('PresenceGroup handler calls messageRouter.registerChannelConfig with adapted config', async () => {
      const opts = makeOpts();
      const cp = new GatewayControlPlane(opts);
      await cp.start();

      const cpc = lastCpcInstance();
      const pgSub = cpc._patternSubscriptions.find(s => s.pattern === 'feature.presence-group.*');
      expect(pgSub).toBeDefined();

      const payload = {
        version: 1,
        channel: 'feature.presence-group.orgiq.workspace',
        config: {
          channel: 'workspace',
          childRealtimeChannel: 'workspace-channel',
          heartbeatInterval: 15000,
          staleTimeout: 45000,
        },
        publishedAt: new Date().toISOString(),
        publisherNodeId: 'op-node-1',
      };

      const ack = await pgSub.handler(payload);

      expect(opts.messageRouter.registerChannelConfig).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'workspace',
          enabled: true,
          persistence: 'none',
          permissions: { publishers: ['role:service'], subscribers: ['role:member'] },
        }),
      );
      expect(ack.status).toBe('applied');
    });
  });

  describe('stop()', () => {
    it('unsubscribes all pattern subscriptions and stops the channel', async () => {
      const opts = makeOpts();
      const cp = new GatewayControlPlane(opts);
      await cp.start();

      const cpc = lastCpcInstance();
      await cp.stop();

      for (const sub of cpc._patternSubscriptions) {
        expect(sub.unsubscribed).toBe(true);
      }
      expect(cpc._stopped).toBe(true);
    });

    it('can be called without start() without throwing', async () => {
      const opts = makeOpts();
      const cp = new GatewayControlPlane(opts);
      // No start() called — subscriptions map is empty
      await expect(cp.stop()).resolves.toBeUndefined();
    });
  });
});
