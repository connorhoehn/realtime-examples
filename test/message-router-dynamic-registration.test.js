'use strict';
// test/message-router-dynamic-registration.test.js
// Unit tests for MessageRouter.registerChannelConfig() + getChannelConfig().
//
// These methods implement DC v0.36.0 dynamic channel registration via the
// ControlPlaneChannel subscriber. No Redis required.

const EventEmitter = require('events');
const MessageRouter = require('../src/core/message-router');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

class NoopLogger {
  debug() {} info() {} warn() {} error() {}
}

class SpyLogger {
  constructor() { this.warns = []; this.infos = []; }
  debug() {}
  info(msg, meta) { this.infos.push({ msg, meta }); }
  warn(msg, meta) { this.warns.push({ msg, meta }); }
  error() {}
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

function makeChatConfig(overrides = {}) {
  return {
    name: 'chat',
    enabled: true,
    persistence: 'none',
    permissions: { publishers: [], subscribers: [] },
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('MessageRouter dynamic channel registration (DC v0.36)', () => {
  describe('registerChannelConfig()', () => {
    it('stores config and allows getChannelConfig() to retrieve it', () => {
      const router = makeRouter();
      const config = makeChatConfig();
      router.registerChannelConfig(config);
      const result = router.getChannelConfig('chat');
      expect(result).toEqual(config);
    });

    it('overwrites previous config for the same channel (idempotent)', () => {
      const router = makeRouter();
      router.registerChannelConfig(makeChatConfig({ enabled: true }));
      router.registerChannelConfig(makeChatConfig({ enabled: false }));
      expect(router.getChannelConfig('chat').enabled).toBe(false);
    });

    it('stores multiple channels independently', () => {
      const router = makeRouter();
      const chatConfig = makeChatConfig({ name: 'chat' });
      const presenceConfig = makeChatConfig({ name: 'presence', persistence: 'redis' });
      router.registerChannelConfig(chatConfig);
      router.registerChannelConfig(presenceConfig);
      expect(router.getChannelConfig('chat')).toEqual(chatConfig);
      expect(router.getChannelConfig('presence')).toEqual(presenceConfig);
    });

    it('logs info when config is registered', () => {
      const logger = new SpyLogger();
      const router = makeRouter({ logger });
      router.registerChannelConfig(makeChatConfig());
      const infoMsgs = logger.infos.map((e) => e.msg);
      expect(infoMsgs.some((m) => m.includes('registered dynamic channel config'))).toBe(true);
    });

    it('logs warn and does not throw when config is missing name', () => {
      const logger = new SpyLogger();
      const router = makeRouter({ logger });
      router.registerChannelConfig({});  // no `name`
      expect(logger.warns.length).toBeGreaterThan(0);
      expect(router.getChannelConfig(undefined)).toBeNull();
    });

    it('logs warn and does not throw when config is null', () => {
      const logger = new SpyLogger();
      const router = makeRouter({ logger });
      router.registerChannelConfig(null);
      expect(logger.warns.length).toBeGreaterThan(0);
    });
  });

  describe('getChannelConfig()', () => {
    it('returns null for unknown channel', () => {
      const router = makeRouter();
      expect(router.getChannelConfig('nonexistent')).toBeNull();
    });

    it('returns null before any config is registered', () => {
      const router = makeRouter();
      expect(router.getChannelConfig('chat')).toBeNull();
    });

    it('returns stored config after registerChannelConfig', () => {
      const router = makeRouter();
      const config = makeChatConfig({ name: 'myroom', maxHistory: 50 });
      router.registerChannelConfig(config);
      expect(router.getChannelConfig('myroom')).toStrictEqual(config);
    });
  });
});
