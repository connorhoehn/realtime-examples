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
 */

const PATTERN = 'captions:*';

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
  /** messageRouter with sendToChannel(channel, frame). */
  messageRouter: { sendToChannel: (channel: string, frame: Record<string, unknown>) => void };
  redisUrl?: string;
  logger?: { info?: (m: string, x?: unknown) => void; warn?: (m: string, x?: unknown) => void };
  _redisFactory?: (url: string) => any;
}

export async function start({ messageRouter, redisUrl, logger, _redisFactory }: CaptionRelayOpts): Promise<{ stop: () => Promise<void> }> {
  if (!messageRouter || typeof messageRouter.sendToChannel !== 'function') {
    throw new Error('caption-relay: messageRouter with sendToChannel is required');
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
      // The redis channel IS the WS channel — captions:<channelArn>.
      messageRouter.sendToChannel(channel, {
        type: 'caption',
        channel,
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
