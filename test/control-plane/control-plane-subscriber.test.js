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
    it('calls channel.start() and subscribes to feature.realtime-channel.*', async () => {
      const opts = makeOpts();
      const cp = new GatewayControlPlane(opts);
      await cp.start();

      const cpc = lastCpcInstance();
      expect(cpc._started).toBe(true);
      expect(cpc._subscriptions).toHaveLength(1);
      expect(cpc._subscriptions[0].topic).toBe('feature.realtime-channel.*');
    });

    it('on config payload arrival, calls messageRouter.registerChannelConfig', async () => {
      const opts = makeOpts();
      const cp = new GatewayControlPlane(opts);
      await cp.start();

      const cpc = lastCpcInstance();
      const { handler } = cpc._subscriptions[0];

      const payload = {
        version: 1,
        channel: 'feature.realtime-channel.chat',
        config: { name: 'chat', enabled: true, persistence: 'none', permissions: {} },
        publishedAt: new Date().toISOString(),
        publisherNodeId: 'op-node-1',
      };

      const ack = await handler(payload);

      expect(opts.messageRouter.registerChannelConfig).toHaveBeenCalledTimes(1);
      expect(opts.messageRouter.registerChannelConfig).toHaveBeenCalledWith(payload.config);
      expect(ack.status).toBe('applied');
      expect(ack.channel).toBe(payload.channel);
      expect(ack.appliedVersion).toBe(1);
      expect(ack.subscriberNodeId).toBe('gw-node-1');
    });

    it('on handler throw, returns ack with status=rejected (does not crash)', async () => {
      const opts = makeOpts();
      opts.messageRouter.registerChannelConfig.mockImplementation(() => {
        throw new Error('boom');
      });
      const cp = new GatewayControlPlane(opts);
      await cp.start();

      const cpc = lastCpcInstance();
      const { handler } = cpc._subscriptions[0];

      const payload = {
        version: 2,
        channel: 'feature.realtime-channel.presence',
        config: { name: 'presence', enabled: true, persistence: 'redis', permissions: {} },
        publishedAt: new Date().toISOString(),
      };

      const ack = await handler(payload);

      expect(ack.status).toBe('rejected');
      expect(ack.error).toBe('boom');
      expect(ack.appliedVersion).toBe(2);
      // logger.error should have been called
      expect(opts.logger.error).toHaveBeenCalled();
    });
  });

  describe('stop()', () => {
    it('unsubscribes all subscriptions and stops the channel', async () => {
      const opts = makeOpts();
      const cp = new GatewayControlPlane(opts);
      await cp.start();

      const cpc = lastCpcInstance();
      await cp.stop();

      expect(cpc._subscriptions[0].unsubscribed).toBe(true);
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
