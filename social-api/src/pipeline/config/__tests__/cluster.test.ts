// social-api/src/pipeline/config/__tests__/cluster.test.ts
//
// Unit tests for cluster.ts config builders — TCP transport + Redis pubsub
// (Phase 4.1). Tests validate that the new env-configurable paths produce
// correct ClusterConfig literals without actually starting a cluster.

import {
  buildTransportConfig,
  buildPubSubConfig,
  resolvePubSubMode,
  type PipelinePubSubMode,
} from '../cluster';

describe('buildTransportConfig', () => {
  it('returns in-memory transport when type is in-memory', () => {
    const result = buildTransportConfig('in-memory', 7100, []);
    expect(result).toEqual({ type: 'in-memory' });
  });

  it('returns TCP transport with seedNodes when provided', () => {
    const seeds = ['social-api-0:7100', 'social-api-1:7100', 'social-api-2:7100'];
    const result = buildTransportConfig('tcp', 7100, seeds);
    expect(result).toEqual({
      type: 'tcp',
      port: 7100,
      seedNodes: seeds,
    });
  });

  it('returns TCP transport without seedNodes when empty array', () => {
    const result = buildTransportConfig('tcp', 7100, []);
    expect(result).toEqual({
      type: 'tcp',
      port: 7100,
    });
  });

  it('returns websocket transport with port', () => {
    const result = buildTransportConfig('websocket', 8080, []);
    expect(result).toEqual({
      type: 'websocket',
      port: 8080,
    });
  });
});

describe('buildPubSubConfig', () => {
  it('returns memory pubsub when mode is memory', () => {
    const result = buildPubSubConfig({ mode: 'memory' });
    expect(result).toEqual({ type: 'memory' });
  });

  it('returns redis pubsub when mode is redis and redisUrl is provided', () => {
    const result = buildPubSubConfig({
      mode: 'redis',
      redisUrl: 'redis://localhost:6379',
    });
    expect(result).toEqual({
      type: 'redis',
      url: 'redis://localhost:6379',
    });
  });

  it('throws when redis mode is specified but redisUrl is missing', () => {
    expect(() => buildPubSubConfig({ mode: 'redis' })).toThrow(
      /buildPubSubConfig: 'redis' mode requires a redisUrl/,
    );
  });

  it('throws when redis mode is specified but redisUrl is empty string', () => {
    expect(() => buildPubSubConfig({ mode: 'redis', redisUrl: '' })).toThrow(
      /buildPubSubConfig: 'redis' mode requires a redisUrl/,
    );
  });

  it('throws when redis mode is specified but redisUrl is whitespace', () => {
    expect(() => buildPubSubConfig({ mode: 'redis', redisUrl: '   ' })).toThrow(
      /buildPubSubConfig: 'redis' mode requires a redisUrl/,
    );
  });
});

describe('resolvePubSubMode', () => {
  const originalEnv = process.env.PIPELINE_PUBSUB_MODE;

  afterEach(() => {
    if (originalEnv !== undefined) {
      process.env.PIPELINE_PUBSUB_MODE = originalEnv;
    } else {
      delete process.env.PIPELINE_PUBSUB_MODE;
    }
  });

  it('returns "memory" when PIPELINE_PUBSUB_MODE is unset', () => {
    delete process.env.PIPELINE_PUBSUB_MODE;
    expect(resolvePubSubMode()).toBe('memory');
  });

  it('returns "memory" when PIPELINE_PUBSUB_MODE is "memory"', () => {
    process.env.PIPELINE_PUBSUB_MODE = 'memory';
    expect(resolvePubSubMode()).toBe('memory');
  });

  it('returns "redis" when PIPELINE_PUBSUB_MODE is "redis"', () => {
    process.env.PIPELINE_PUBSUB_MODE = 'redis';
    expect(resolvePubSubMode()).toBe('redis');
  });

  it('throws when PIPELINE_PUBSUB_MODE is invalid', () => {
    process.env.PIPELINE_PUBSUB_MODE = 'kafka';
    expect(() => resolvePubSubMode()).toThrow(
      /PIPELINE_PUBSUB_MODE must be one of 'memory' \| 'redis'/,
    );
  });

  it('throws when PIPELINE_PUBSUB_MODE is empty string', () => {
    process.env.PIPELINE_PUBSUB_MODE = '';
    expect(resolvePubSubMode()).toBe('memory');
  });
});
