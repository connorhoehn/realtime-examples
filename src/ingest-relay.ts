// src/ingest-relay.ts
/**
 * IngestRelay — bridges Redis pub/sub `ingest:events` into the gateway's
 * `ingestEventSource` EventEmitter.
 */

const CHANNEL = 'ingest:events';

function resolveRedisUrl(override?: string): string {
  if (override) return override;
  if (process.env.REDIS_URL) return process.env.REDIS_URL;
  const host = process.env.REDIS_ENDPOINT || 'redis';
  const port = process.env.REDIS_PORT || 6379;
  return `redis://${host}:${port}`;
}

function defaultRedisFactory(url: string): any {
  // eslint-disable-next-line global-require
  const redis = require('redis');
  return redis.createClient({ url });
}

interface IngestRelayOpts {
  eventSource: any;
  redisUrl?: string;
  logger?: any;
  _redisFactory?: (url: string) => any;
}

/**
 * Start the ingest relay.
 *
 * @returns {Promise<{ stop: () => Promise<void> }>}
 */
async function start({ eventSource, redisUrl, logger, _redisFactory }: IngestRelayOpts = {} as any): Promise<{ stop: () => Promise<void> }> {
  if (!eventSource || typeof eventSource.emit !== 'function') {
    throw new Error('ingest-relay: eventSource with .emit is required');
  }

  const log = logger || console;
  const url = resolveRedisUrl(redisUrl);
  const factory = _redisFactory || defaultRedisFactory;

  const client = factory(url);

  if (typeof client.on === 'function') {
    client.on('error', (err: any) => {
      log.warn?.('[ingest-relay] redis client error', { error: err && err.message });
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
      log.warn?.('[ingest-relay] failed to parse message as JSON', {
        channel,
        error: err && err.message,
      });
      return;
    }

    let event: any = parsed;
    if (parsed && parsed.eventName && parsed.payload && typeof parsed.payload === 'object') {
      event = parsed.payload;
    }

    if (!event || typeof event !== 'object' || typeof event.type !== 'string') {
      log.warn?.('[ingest-relay] dropping message with no .type field', { channel });
      return;
    }

    try {
      eventSource.emit('event', event);
    } catch (err: any) {
      log.warn?.('[ingest-relay] listener threw on event emit', {
        type: event.type,
        error: err && err.message,
      });
    }
  }

  await client.subscribe(CHANNEL, onMessage);
  log.info?.(`[ingest-relay] subscribed to ${CHANNEL}`);

  let stopped = false;
  async function stop(): Promise<void> {
    if (stopped) return;
    stopped = true;
    try {
      if (typeof client.unsubscribe === 'function') {
        await client.unsubscribe(CHANNEL);
      }
    } catch (err: any) {
      log.warn?.('[ingest-relay] error during unsubscribe', { error: err && err.message });
    }
    try {
      if (typeof client.quit === 'function') {
        await client.quit();
      } else if (typeof client.disconnect === 'function') {
        await client.disconnect();
      }
    } catch (err: any) {
      log.warn?.('[ingest-relay] error during client shutdown', { error: err && err.message });
    }
  }

  return { stop };
}

export { start, resolveRedisUrl, CHANNEL };
