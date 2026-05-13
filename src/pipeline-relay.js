// src/pipeline-relay.js
/**
 * PipelineRelay — bridges Redis pub/sub `pipeline.events.*` channels into
 * the gateway's existing `pipelineEventSource` EventEmitter.
 *
 * Replaces the EventBus → pipelineEventSource bridge that was previously
 * wired in `server.js` around the gateway-side PipelineModule bootstrap.
 * Instead of importing `distributed-core`'s `PipelineModule` in-process,
 * the relay subscribes to the Redis channels that `PipelineModule` (running
 * elsewhere — e.g. social-api) publishes its `BusEvent` payloads on.
 *
 * Channel naming (verified live with `redis-cli psubscribe "*"`):
 *   dcore:topic:pipeline.events.<nodeId>   per-node fan-out from PipelineModule's EventBus
 *
 * The `dcore:topic:` prefix is added by distributed-core's RedisPubSubManager
 * (see `gateway/pubsub/RedisPubSubManager.js`, default `channelPrefix`). The
 * relay must include the prefix in its psubscribe pattern or it sees no
 * events — symptom is "pipelines run to completion but the UI stays in
 * 'Running' until refresh."
 *
 * Payload (per pmessage):
 *   JSON-encoded envelope from distributed-core's RedisPubSubManager —
 *   `{ topic, payload, metadata }`. The `payload` field carries the actual
 *   `BusEvent` (`{ id, type, payload, timestamp, sourceNodeId, version }`)
 *   that `PipelineBridge._handleEvent` consumes once re-emitted as `'event'`.
 *   We unwrap the envelope before forwarding.
 *
 * Contract (the bridge already understands raw `BusEvent` via `isBusEvent`,
 * so we forward verbatim — no shape transformation here).
 *
 * Lifecycle:
 *   const stop = await start({ eventSource, redisUrl, logger });
 *   ...
 *   await stop();
 */

'use strict';

const PATTERN = 'dcore:topic:pipeline.events.*';

/**
 * Build the redis URL the gateway uses elsewhere — mirrors the resolution
 * in `src/server.js` so the relay always connects to the same instance.
 *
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
 * Default factory — defers loading the `redis` module so unit tests can
 * inject a stub via `_redisFactory` without the real package being present
 * in the test harness's resolution path.
 *
 * @param {string} url
 * @returns {object} a node-redis v4/v5 client (pre-connect)
 */
function defaultRedisFactory(url) {
  // eslint-disable-next-line global-require
  const redis = require('redis');
  return redis.createClient({ url });
}

/**
 * Start the relay. Connects to Redis, psubscribes to `dcore:topic:pipeline.events.*`,
 * and re-emits each parsed `BusEvent` on the supplied EventEmitter as
 * `'event'` — the exact contract `PipelineBridge._handleEvent` consumes.
 *
 * @param {object} opts
 * @param {import('events').EventEmitter} opts.eventSource
 *   The gateway's `pipelineEventSource` EventEmitter. Must expose `.emit`.
 * @param {string} [opts.redisUrl]
 *   Override redis URL. Defaults to `process.env.REDIS_URL` or
 *   `redis://${REDIS_ENDPOINT}:${REDIS_PORT}`.
 * @param {object} [opts.logger]
 *   Logger with `.info/.warn/.error`. Falls back to console.
 * @param {(url: string) => object} [opts._redisFactory]
 *   Test seam — inject a redis client factory. Production callers should
 *   leave this unset.
 * @returns {Promise<{ stop: () => Promise<void> }>}
 *   Resolves after the subscription is active. Returned `stop()` is
 *   idempotent and safe to await during graceful shutdown.
 */
async function start({ eventSource, redisUrl, logger, _redisFactory } = {}) {
  if (!eventSource || typeof eventSource.emit !== 'function') {
    throw new Error('pipeline-relay: eventSource with .emit is required');
  }

  const log = logger || console;
  const url = resolveRedisUrl(redisUrl);
  const factory = _redisFactory || defaultRedisFactory;

  const client = factory(url);

  // Surface connection errors at warn — never crash. The relay is best-effort:
  // if Redis goes away the bridge stops receiving events but the gateway
  // (chat / presence / cursor / crdt) keeps running.
  if (typeof client.on === 'function') {
    client.on('error', (err) => {
      log.warn?.('[pipeline-relay] redis client error', { error: err && err.message });
    });
  }

  // node-redis v4/v5 requires explicit connect(). A stub returning a
  // pre-connected client may omit it.
  if (typeof client.connect === 'function') {
    await client.connect();
  }

  /**
   * pmessage handler. node-redis v4/v5 invokes pSubscribe listeners as
   * `(message, channel)` — we only need the JSON message body; the channel
   * suffix carries the source nodeId but `BusEvent.sourceNodeId` already
   * conveys it on the wire.
   *
   * @param {string} message
   * @param {string} channel
   */
  function onMessage(message, channel) {
    let parsed;
    try {
      parsed = JSON.parse(message);
    } catch (err) {
      log.warn?.('[pipeline-relay] failed to parse pmessage as JSON', {
        channel,
        error: err && err.message,
      });
      return;
    }
    // Distributed-core's RedisPubSubManager wraps every publish in
    // `{ topic, payload, metadata }`. Unwrap. Discriminate on `.topic`
    // (wrapper-only field) rather than `.payload`-is-an-object — raw
    // BusEvents carry their own `.payload` field and would otherwise be
    // mis-classified as wrapped.
    const isWrappedEnvelope =
      parsed && typeof parsed === 'object'
      && typeof parsed.topic === 'string'
      && parsed.payload && typeof parsed.payload === 'object';
    const busEvent = isWrappedEnvelope ? parsed.payload : parsed;
    if (!busEvent || typeof busEvent !== 'object' || typeof busEvent.type !== 'string') {
      log.warn?.('[pipeline-relay] dropping pmessage with no .type field', { channel });
      return;
    }
    // Pass through verbatim — PipelineBridge.isBusEvent + mapBusEventToWireEvent
    // handle the BusEvent → wire-shape conversion. Filtering is the bridge's job.
    try {
      eventSource.emit('event', busEvent);
    } catch (err) {
      // A misbehaving listener must not poison the relay loop.
      log.warn?.('[pipeline-relay] listener threw on event emit', {
        type: busEvent.type,
        error: err && err.message,
      });
    }
  }

  await client.pSubscribe(PATTERN, onMessage);
  log.info?.(`[pipeline-relay] subscribed to ${PATTERN}`);

  let stopped = false;
  async function stop() {
    if (stopped) return;
    stopped = true;
    try {
      if (typeof client.pUnsubscribe === 'function') {
        await client.pUnsubscribe(PATTERN);
      }
    } catch (err) {
      log.warn?.('[pipeline-relay] error during pUnsubscribe', { error: err && err.message });
    }
    try {
      if (typeof client.quit === 'function') {
        await client.quit();
      } else if (typeof client.disconnect === 'function') {
        await client.disconnect();
      }
    } catch (err) {
      log.warn?.('[pipeline-relay] error during client shutdown', { error: err && err.message });
    }
  }

  return { stop };
}

module.exports = {
  start,
  resolveRedisUrl,
  PATTERN,
};
