// src/pipeline-relay.ts
/**
 * PipelineRelay — bridges Redis pub/sub `pipeline.events.*` channels into
 * the gateway's existing `pipelineEventSource` EventEmitter.
 *
 * Two lanes (NFR #130):
 *   - 'all' (PIPELINE_USE_REDIS_RELAY=true, or no MQ): every event; the MQ
 *     copy of a lifecycle event is dropped by id in the bridge (NFR #35).
 *   - 'hot' (MQ-only mode): only what platform-api does NOT put on MQ —
 *     event-catalog `isPipelineHotLaneEvent`: checkpoints, heartbeats, step
 *     context patches, every `pipeline:llm:*` event, and bodies over the MQ
 *     cap. Without it those reached no browser in MQ-only mode.
 *
 * Every replica pattern-subscribes, so every replica hears every relayed
 * event: each one is tagged PIPELINE_LOCAL_DELIVERY and the bridge delivers
 * it to this replica's own sockets only (NFR #58), whatever scope MQ events use.
 */

import { isPipelineHotLaneEvent, PIPELINE_MQ_MAX_BODY_BYTES } from '@connorhoehn/event-catalog';

const PATTERN = 'dcore:topic:pipeline.events.*';

/** Non-enumerable tag on a relayed BusEvent: deliver to this replica's sockets only. */
const PIPELINE_LOCAL_DELIVERY: unique symbol = Symbol.for('realtime-examples.pipeline.localDelivery') as any;

type RelayLane = 'all' | 'hot';

/**
 * Hot lane membership for a relayed event. `messageBytes` is the Redis
 * message's UTF-8 length; the MQ relay measures `JSON.stringify(busEvent)`,
 * which a parse/stringify round trip never makes longer, so only a message
 * over the cap needs the exact measure.
 */
function isHotLane(busEvent: any, messageBytes: number): boolean {
  if (isPipelineHotLaneEvent(busEvent.type)) return true;
  if (messageBytes <= PIPELINE_MQ_MAX_BODY_BYTES) return false;
  let bytes = messageBytes;
  try { bytes = Buffer.byteLength(JSON.stringify(busEvent)); } catch { /* keep the upper bound */ }
  return isPipelineHotLaneEvent(busEvent.type, bytes);
}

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
  /** 'all' (default) or 'hot' — see the header. */
  lane?: RelayLane;
  _redisFactory?: (url: string) => any;
}

interface PipelineRelayStats { lane: RelayLane; relayed: number; skippedMqLane: number }

/**
 * Start the relay.
 *
 * @returns {Promise<{ stop: () => Promise<void> }>}
 */
async function start({ eventSource, redisUrl, logger, lane = 'all', _redisFactory }: PipelineRelayOpts = {} as any): Promise<{ stop: () => Promise<void>; stats: PipelineRelayStats }> {
  if (!eventSource || typeof eventSource.emit !== 'function') {
    throw new Error('pipeline-relay: eventSource with .emit is required');
  }

  const log = logger || console;
  const url = resolveRedisUrl(redisUrl);
  const factory = _redisFactory || defaultRedisFactory;

  const client = factory(url);
  const stats: PipelineRelayStats = { lane, relayed: 0, skippedMqLane: 0 };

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
    if (lane === 'hot' && !isHotLane(busEvent, Buffer.byteLength(message))) {
      stats.skippedMqLane += 1;
      return;
    }
    Object.defineProperty(busEvent, PIPELINE_LOCAL_DELIVERY, { value: true, enumerable: false });
    stats.relayed += 1;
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
  log.info?.(`[pipeline-relay] subscribed to ${PATTERN} (lane=${lane})`);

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

  return { stop, stats };
}

export { start, resolveRedisUrl, PATTERN, PIPELINE_LOCAL_DELIVERY };
export type { RelayLane, PipelineRelayStats };
