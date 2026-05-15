// src/pipeline-relay.ts
/**
 * PipelineRelay — bridges Redis pub/sub `pipeline.events.*` channels into
 * the gateway's existing `pipelineEventSource` EventEmitter.
 */

const PATTERN = 'dcore:topic:pipeline.events.*';

/**
 * Build the redis URL the gateway uses elsewhere.
 */
function resolveRedisUrl(override?: string): string {
  if (override) return override;
  if (process.env.REDIS_URL) return process.env.REDIS_URL;
  const host = process.env.REDIS_ENDPOINT || 'redis';
  const port = process.env.REDIS_PORT || 6379;
  return `redis://${host}:${port}`;
}

/**
 * Default factory — defers loading the `redis` module so unit tests can
 * inject a stub via `_redisFactory`.
 */
function defaultRedisFactory(url: string): any {
  // eslint-disable-next-line global-require
  const redis = require('redis');
  return redis.createClient({ url });
}

interface PipelineRelayOpts {
  eventSource: any;
  redisUrl?: string;
  logger?: any;
  _redisFactory?: (url: string) => any;
}

/**
 * Start the relay.
 *
 * @returns {Promise<{ stop: () => Promise<void> }>}
 */
async function start({ eventSource, redisUrl, logger, _redisFactory }: PipelineRelayOpts = {} as any): Promise<{ stop: () => Promise<void> }> {
  if (!eventSource || typeof eventSource.emit !== 'function') {
    throw new Error('pipeline-relay: eventSource with .emit is required');
  }

  const log = logger || console;
  const url = resolveRedisUrl(redisUrl);
  const factory = _redisFactory || defaultRedisFactory;

  const client = factory(url);

  if (typeof client.on === 'function') {
    client.on('error', (err: any) => {
      log.warn?.('[pipeline-relay] redis client error', { error: err && err.message });
    });
  }

  if (typeof client.connect === 'function') {
    await client.connect();
  }

  function onMessage(message: string, channel: string): void {
    let parsed: any;
    try {
      parsed = JSON.parse(message);
    } catch (err: any) {
      log.warn?.('[pipeline-relay] failed to parse pmessage as JSON', {
        channel,
        error: err && err.message,
      });
      return;
    }
    const isWrappedEnvelope =
      parsed && typeof parsed === 'object'
      && typeof parsed.topic === 'string'
      && parsed.payload && typeof parsed.payload === 'object';
    const busEvent = isWrappedEnvelope ? parsed.payload : parsed;
    if (!busEvent || typeof busEvent !== 'object' || typeof busEvent.type !== 'string') {
      log.warn?.('[pipeline-relay] dropping pmessage with no .type field', { channel });
      return;
    }
    try {
      eventSource.emit('event', busEvent);
    } catch (err: any) {
      log.warn?.('[pipeline-relay] listener threw on event emit', {
        type: busEvent.type,
        error: err && err.message,
      });
    }
  }

  await client.pSubscribe(PATTERN, onMessage);
  log.info?.(`[pipeline-relay] subscribed to ${PATTERN}`);

  let stopped = false;
  async function stop(): Promise<void> {
    if (stopped) return;
    stopped = true;
    try {
      if (typeof client.pUnsubscribe === 'function') {
        await client.pUnsubscribe(PATTERN);
      }
    } catch (err: any) {
      log.warn?.('[pipeline-relay] error during pUnsubscribe', { error: err && err.message });
    }
    try {
      if (typeof client.quit === 'function') {
        await client.quit();
      } else if (typeof client.disconnect === 'function') {
        await client.disconnect();
      }
    } catch (err: any) {
      log.warn?.('[pipeline-relay] error during client shutdown', { error: err && err.message });
    }
  }

  return { stop };
}

export { start, resolveRedisUrl, PATTERN };
