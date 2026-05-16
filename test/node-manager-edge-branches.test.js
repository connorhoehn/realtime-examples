// test/node-manager-edge-branches.test.js
//
// Covers the six uncovered branches in src/core/node-manager.ts:
//   1. startHeartbeat interval catch (lines 148-152) — updateHeartbeat throws
//   2. registerClient object-typed metadata (line 208) — JSON.stringify path
//   3. subscribeClientToChannel Redis catch (line 271) — sAdd throws
//   4. unsubscribeClientFromChannel Redis catch (line 310) — sRem throws
//   5. getNodesForChannel Redis catch (lines 338-339) — sMembers throws
//   6. shutdown non-ClientClosedError path (line 520) — generic Redis error

'use strict';

const NodeManager = require('../src/core/node-manager');

class NoopLogger {
  debug() {} info() {} warn() {} error() {}
}

function makePipeline() {
  return {
    sRem: jest.fn().mockReturnThis(),
    exec: jest.fn().mockResolvedValue([]),
  };
}

function makeRedis() {
  const pipeline = makePipeline();
  return {
    sAdd: jest.fn().mockResolvedValue(1),
    sRem: jest.fn().mockResolvedValue(1),
    sMembers: jest.fn().mockResolvedValue([]),
    sCard: jest.fn().mockResolvedValue(0),
    get: jest.fn().mockResolvedValue(null),
    set: jest.fn().mockResolvedValue('OK'),
    del: jest.fn().mockResolvedValue(1),
    hSet: jest.fn().mockResolvedValue(1),
    expire: jest.fn().mockResolvedValue(1),
    multi: jest.fn().mockReturnValue(pipeline),
    quit: jest.fn().mockResolvedValue('OK'),
  };
}

function makeLogger() {
  return { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
}

// ── 1. heartbeat interval catch (lines 148-152) ─────────────────────────────

describe('NodeManager — startHeartbeat interval catch', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    jest.useRealTimers();
    jest.clearAllMocks();
  });

  test('logs error when updateHeartbeat rejects inside the interval callback', async () => {
    const logger = makeLogger();
    const nm = new NodeManager(makeRedis(), logger);
    jest.spyOn(nm, 'updateHeartbeat').mockRejectedValue(new Error('Redis connection refused'));

    nm.startHeartbeat();
    await jest.advanceTimersByTimeAsync(30000);

    expect(logger.error).toHaveBeenCalledWith('Heartbeat failed:', expect.any(Error));
    clearInterval(nm.heartbeatInterval);
    nm.heartbeatInterval = null;
  });
});

// ── 2. registerClient object-typed metadata (line 208) ──────────────────────

describe('NodeManager — registerClient object-typed metadata', () => {
  test('JSON-stringifies object-valued metadata fields before hSet', async () => {
    const redis = makeRedis();
    const nm = new NodeManager(redis, new NoopLogger());

    await nm.registerClient('c1', { role: 'admin', extra: { plan: 'pro', seats: 5 } });

    expect(redis.hSet).toHaveBeenCalled();
    const serialized = redis.hSet.mock.calls[0][1];
    expect(serialized.role).toBe('admin');
    expect(serialized.extra).toBe('{"plan":"pro","seats":5}');
  });
});

// ── 3. subscribeClientToChannel Redis catch (line 271) ──────────────────────

describe('NodeManager — subscribeClientToChannel Redis error', () => {
  test('logs error and does not throw when sAdd rejects', async () => {
    const logger = makeLogger();
    const redis = makeRedis();
    redis.sAdd = jest.fn().mockRejectedValue(new Error('sAdd timeout'));
    const nm = new NodeManager(redis, logger);

    await expect(nm.subscribeClientToChannel('c1', 'room:1')).resolves.not.toThrow();

    expect(logger.error).toHaveBeenCalledWith(
      'Failed to subscribe client to channel',
      expect.objectContaining({ clientId: 'c1', channel: 'room:1' }),
    );
  });
});

// ── 4. unsubscribeClientFromChannel Redis catch (line 310) ──────────────────

describe('NodeManager — unsubscribeClientFromChannel Redis error', () => {
  test('logs error and does not throw when sRem rejects with remaining local clients', async () => {
    const logger = makeLogger();
    const redis = makeRedis();
    redis.sRem = jest.fn().mockRejectedValue(new Error('sRem unavailable'));
    const nm = new NodeManager(redis, logger);

    // Pre-seed local state: two clients so hasChannelClients stays true after removal
    nm.channelToClients.set('room:1', new Set(['c1', 'c2']));

    await expect(nm.unsubscribeClientFromChannel('c1', 'room:1')).resolves.not.toThrow();

    expect(logger.error).toHaveBeenCalledWith(
      'Failed to unsubscribe client from channel',
      expect.objectContaining({ clientId: 'c1', channel: 'room:1' }),
    );
  });
});

// ── 5. getNodesForChannel Redis catch (lines 338-339) ───────────────────────

describe('NodeManager — getNodesForChannel Redis error', () => {
  test('returns [nodeId] and logs error when sMembers rejects', async () => {
    const logger = makeLogger();
    const redis = makeRedis();
    redis.sMembers = jest.fn().mockRejectedValue(new Error('connection timeout'));
    const nm = new NodeManager(redis, logger);

    const result = await nm.getNodesForChannel('room:1');

    expect(result).toEqual([nm.nodeId]);
    expect(logger.error).toHaveBeenCalledWith(
      'Failed to get nodes for channel',
      expect.objectContaining({ channel: 'room:1' }),
    );
  });
});

// ── 6. shutdown non-ClientClosedError path (line 520) ───────────────────────

describe('NodeManager — shutdown non-ClientClosedError error path', () => {
  test('calls logger.error (not warn) when Redis throws a generic error during cleanup', async () => {
    const logger = makeLogger();
    const redis = makeRedis();
    redis.sMembers = jest.fn().mockRejectedValue(new Error('ECONNREFUSED'));
    const nm = new NodeManager(redis, logger);

    await expect(nm.shutdown()).resolves.not.toThrow();

    expect(logger.error).toHaveBeenCalledWith('Error during node shutdown:', expect.any(Error));
    expect(logger.warn).not.toHaveBeenCalled();
  });
});
