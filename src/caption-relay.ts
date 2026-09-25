// src/caption-relay.ts
/**
 * CaptionRelay — bridges the live-captions sidecar's Redis publishes
 * (`captions:<channelArn>`, one JSON caption line per message) onto the
 * gateway WebSocket as `{ type: 'caption', channel: 'captions:<arn>',
 * data: <line> }` frames.
 *
 * Delivery rides the generic subscribe service: a client that wants a
 * call's captions sends `{ service:'subscribe', action:'subscribe',
 * channel: 'captions:<arn>' }` and receives every line; unsubscribe (or
 * disconnect) stops them. The relay itself is stateless fan-out — no
 * buffering, no replay (a caption line is worthless seconds later).
 *
 * Mirrors src/pipeline-relay.ts (Redis psubscribe → local emit) with the
 * same injectable redis factory for unit tests.
 *
 * LOCAL DELIVERY ONLY (document calls lane C, 2026-09-24). Every gateway
 * replica runs this relay and pattern-subscribes `captions:*`, so every
 * replica already hears every line. `messageRouter.sendToChannel` is
 * cluster-wide — it re-publishes to every node that has a subscriber — so
 * with N replicas each subscriber got each line N times. Each replica now
 * hands the line to its OWN sockets only (`broadcastToLocalChannel`), which
 * is exactly once per subscriber at any replica count, with no leader to
 * elect and no extra Redis hop. Same fix the pipeline relay made (NFR #58).
 */

const PATTERN = 'captions:*';

/**
 * WS channel names are capped at 50 chars (alnum/hyphen/underscore/colon)
 * by the subscribe service's validator, and a raw channelArn is 62 chars
 * with a slash. The WIRE channel is therefore `captions:<sha1(arn)[:24]>`
 * — 33 chars, charset-safe. The frontend computes the SAME hash
 * (frontend/src/lib/captionChannel.ts — keep in lockstep); the sidecar
 * keeps publishing on the readable full-arn Redis channel.
 */
export function captionWsChannel(channelArn: string): string {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { createHash } = require('crypto');
  const hash = createHash('sha1').update(channelArn).digest('hex').slice(0, 24);
  return `captions:${hash}`;
}

function resolveRedisUrl(override?: string): string {
  if (override) return override;
  if (process.env.REDIS_URL) return process.env.REDIS_URL;
  const host = process.env.REDIS_ENDPOINT || 'redis';
  const port = process.env.REDIS_PORT || 6379;
  return `redis://${host}:${port}`;
}

function defaultRedisFactory(url: string): any {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const redis = require('redis');
  return redis.createClient({ url });
}

interface CaptionRelayOpts {
  /** messageRouter with broadcastToLocalChannel(channel, frame) — this replica's sockets only. */
  messageRouter: { broadcastToLocalChannel: (channel: string, frame: Record<string, unknown>) => unknown };
  redisUrl?: string;
  logger?: { info?: (m: string, x?: unknown) => void; warn?: (m: string, x?: unknown) => void };
  _redisFactory?: (url: string) => any;
}

export async function start({ messageRouter, redisUrl, logger, _redisFactory }: CaptionRelayOpts): Promise<{ stop: () => Promise<void> }> {
  if (!messageRouter || typeof messageRouter.broadcastToLocalChannel !== 'function') {
    throw new Error('caption-relay: messageRouter with broadcastToLocalChannel is required');
  }
  const log = logger || console;
  const url = resolveRedisUrl(redisUrl);
  const client = (_redisFactory || defaultRedisFactory)(url);

  client.on?.('error', (err: any) => {
    log.warn?.('[caption-relay] redis client error', { error: err?.message });
  });
  if (typeof client.connect === 'function') await client.connect();

  await client.pSubscribe(PATTERN, (message: string, channel: string) => {
    try {
      const line = JSON.parse(message);
      const arn = channel.slice('captions:'.length);
      const wsChannel = captionWsChannel(arn);
      messageRouter.broadcastToLocalChannel(wsChannel, {
        type: 'caption',
        channel: wsChannel,
        data: line,
      });
    } catch (err: any) {
      log.warn?.('[caption-relay] dropped malformed caption', { channel, error: err?.message });
    }
  });
  log.info?.('[caption-relay] subscribed', { pattern: PATTERN, url });

  return {
    stop: async () => {
      try { await client.pUnsubscribe(PATTERN); } catch { /* closing */ }
      try { await client.quit(); } catch { /* closing */ }
    },
  };
}
