// src/ingest-relay.js
/**
 * IngestRelay — bridges Redis pub/sub `ingest:events` into the gateway's
 * `ingestEventSource` EventEmitter.
 *
 * Mirrors the pipeline-relay pattern: subscribe to a Redis channel, parse
 * incoming JSON, and re-emit on the local EventEmitter that IngestBridge
 * consumes for WebSocket fan-out.
 *
 * Channel: `ingest:events` (published by platform-api's SignalTransport)
 *
 * Payload formats (both supported):
 *   - Legacy: raw IngestEvent objects with a `.type` field.
 *   - EventEnvelope (event-catalog): `{ eventName, payload: IngestEvent, metadata }`
 *     The relay unwraps the envelope and emits `payload` as the event.
 *
 * Lifecycle:
 *   const { stop } = await start({ eventSource, redisUrl, logger });
 *   ...
 *   await stop();
 */

'use strict';

const CHANNEL = 'ingest:events';

/**
 * @param {string} [override]
 * @returns {string}
 */
function resolveRedisUrl(override) {
  if (override) return override;
  if (process.env.REDIS_URL) return process.env.REDIS_URL;
  const host = process.env.REDIS_ENDPOINT || 'redis';
  const port = process.env.REDIS_PORT || 6379;
  return `redis://${host}:${port}`;
}

/**
 * @param {string} url
 * @returns {object}
 */
function defaultRedisFactory(url) {
  // eslint-disable-next-line global-require
  const redis = require('redis');
  return redis.createClient({ url });
}

/**
 * Start the ingest relay. Connects to Redis, subscribes to `ingest:events`,
 * and re-emits each parsed IngestEvent on the supplied EventEmitter as 'event'.
 *
 * @param {object} opts
 * @param {import('events').EventEmitter} opts.eventSource
 * @param {string} [opts.redisUrl]
 * @param {object} [opts.logger]
 * @param {(url: string) => object} [opts._redisFactory]
 * @returns {Promise<{ stop: () => Promise<void> }>}
 */
async function start({ eventSource, redisUrl, logger, _redisFactory } = {}) {
  if (!eventSource || typeof eventSource.emit !== 'function') {
    throw new Error('ingest-relay: eventSource with .emit is required');
  }

  const log = logger || console;
  const url = resolveRedisUrl(redisUrl);
  const factory = _redisFactory || defaultRedisFactory;

  const client = factory(url);

  if (typeof client.on === 'function') {
    client.on('error', (err) => {
      log.warn?.('[ingest-relay] redis client error', { error: err && err.message });
    });
  }

  if (typeof client.connect === 'function') {
    await client.connect();
  }

  /**
   * @param {string} message
   * @param {string} channel
   */
  function onMessage(message, channel) {
    let parsed;
    try {
      parsed = JSON.parse(message);
    } catch (err) {
      log.warn?.('[ingest-relay] failed to parse message as JSON', {
        channel,
        error: err && err.message,
      });
      return;
    }

    // Unwrap EventEnvelope if present (event-catalog format)
    let event = parsed;
    if (parsed && parsed.eventName && parsed.payload && typeof parsed.payload === 'object') {
      event = parsed.payload;
    }

    if (!event || typeof event !== 'object' || typeof event.type !== 'string') {
      log.warn?.('[ingest-relay] dropping message with no .type field', { channel });
      return;
    }

    try {
      eventSource.emit('event', event);
    } catch (err) {
      log.warn?.('[ingest-relay] listener threw on event emit', {
        type: event.type,
        error: err && err.message,
      });
    }
  }

  await client.subscribe(CHANNEL, onMessage);
  log.info?.(`[ingest-relay] subscribed to ${CHANNEL}`);

  let stopped = false;
  async function stop() {
    if (stopped) return;
    stopped = true;
    try {
      if (typeof client.unsubscribe === 'function') {
        await client.unsubscribe(CHANNEL);
      }
    } catch (err) {
      log.warn?.('[ingest-relay] error during unsubscribe', { error: err && err.message });
    }
    try {
      if (typeof client.quit === 'function') {
        await client.quit();
      } else if (typeof client.disconnect === 'function') {
        await client.disconnect();
      }
    } catch (err) {
      log.warn?.('[ingest-relay] error during client shutdown', { error: err && err.message });
    }
  }

  return { stop };
}

module.exports = {
  start,
  resolveRedisUrl,
  CHANNEL,
};
