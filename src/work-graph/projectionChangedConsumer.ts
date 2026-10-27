import { workGraphProjectionChangedDeclaration } from '@connorhoehn/realtime-modules/work-graph';
import { createServiceRequestHeaders } from '@connorhoehn/service-runtime';

/**
 * The durable consumer of `work-graph.projection.changed.v1`.
 *
 * platform-api publishes each projection revision twice: once on the message
 * queue (the durable record) and once as a best-effort Redis signal every
 * gateway replica hears. The signal is what streams react to, but it is lost
 * when Redis is down at that moment or platform-api stops between the two,
 * leaving a stream to its 30 s safety poll; and with nobody draining it the
 * queue only grew. This loop drains the queue, competing with the other
 * replicas, and re-broadcasts each event on the same pub/sub topic so every
 * replica hears it. A message is acknowledged only after the broadcast was
 * accepted: changes made while Redis was down reach their streams as soon as
 * it is back, instead of on the safety poll. Replicas drop the duplicate of a
 * signal they already acted on (`PubSubProjectionChanges`).
 */
export interface ProjectionChanged {
  organizationId: string;
  actorId: string;
  day: string;
  revision: number;
  sourceEventId: string;
}

export const PROJECTION_CHANGED_QUEUE: string =
  workGraphProjectionChangedDeclaration.queue ?? 'work-graph-projection-changed-v1';

const WAIT_TIME_SECONDS = 20;
const MAX_MESSAGES = 10;
const PUBLISH_TIMEOUT_MS = 5_000;
/**
 * How long a received change is retried in hand while Redis is unavailable,
 * once a second, so it goes out within a second of Redis returning. Kept under
 * the queue's 30 s visibility timeout so no other replica holds it meanwhile;
 * past it the message is redelivered.
 */
const RETRY_WINDOW_MS = 20_000;

export function parseProjectionChanged(body: string): ProjectionChanged | null {
  let envelope: { eventName?: unknown; payload?: Record<string, unknown> };
  try {
    envelope = JSON.parse(body);
  } catch {
    return null;
  }
  const payload = envelope?.payload;
  if (envelope?.eventName !== workGraphProjectionChangedDeclaration.name || !payload) return null;
  const { organizationId, actorId, day, revision, sourceEventId } = payload;
  if (typeof organizationId !== 'string' || !organizationId
    || typeof actorId !== 'string' || !actorId
    || typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)
    || !Number.isSafeInteger(revision) || (revision as number) < 1
    || typeof sourceEventId !== 'string') return null;
  return { organizationId, actorId, day, revision: revision as number, sourceEventId };
}

interface QueueMessage { message_id: string; body: string; receipt_handle: string }

export function startProjectionChangedConsumer(options: {
  queueServiceUrl: string;
  /** Re-broadcast to every replica; resolves once the broker accepted it. */
  broadcast: (change: ProjectionChanged) => Promise<void>;
  logger?: { info?(message: string, fields?: object): void; warn?(message: string, fields?: object): void };
  queueName?: string;
  /** Signs each MQ request when set (receiver-specific secret). */
  serviceAuth?: { secret: string; serviceId: string };
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  retryWindowMs?: number;
}): { stop(): Promise<void> } {
  const retryWindowMs = options.retryWindowMs ?? RETRY_WINDOW_MS;
  const base = options.queueServiceUrl.replace(/\/+$/, '');
  const queue = encodeURIComponent(options.queueName ?? PROJECTION_CHANGED_QUEUE);
  const fetchImpl = options.fetch ?? fetch;
  const log = options.logger ?? {};
  const sign = options.serviceAuth
    ? createServiceRequestHeaders({ ...options.serviceAuth, audience: 'message-queue' })
    : undefined;
  let stopped = false;
  // Stopping aborts a parked long poll and ends a backoff at once.
  const abort = new AbortController();
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
    abort.signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
  }));
  const request = (path: string, method: 'GET' | 'DELETE') => {
    const url = `${base}/api/v1/queues/${queue}${path}`;
    return fetchImpl(url, {
      method, headers: sign?.({ url, method, body: '' }) ?? {}, redirect: 'error', signal: abort.signal,
    });
  };
  const withTimeout = <T>(promise: Promise<T>) => Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      const timer = setTimeout(() => reject(new Error(`broadcast took over ${PUBLISH_TIMEOUT_MS} ms`)), PUBLISH_TIMEOUT_MS);
      timer.unref?.();
    }),
  ]);

  async function waitForQueue(): Promise<boolean> {
    // platform-api creates the queue on its first publish; never create it here
    // with a configuration that could disagree with the declaration.
    for (let backoff = 1_000; !stopped; backoff = Math.min(backoff * 2, 30_000)) {
      try {
        const response = await request('/attributes', 'GET');
        if (response.ok) return true;
        if (response.status >= 500) throw new Error(`HTTP ${response.status}`);
      } catch (error) {
        if (stopped) break;
        log.warn?.('[work-graph] projection queue probe failed', { error: (error as Error).message });
      }
      await sleep(backoff);
    }
    return false;
  }

  async function pass(): Promise<void> {
    const response = await request(`/messages?waitTimeSeconds=${WAIT_TIME_SECONDS}&maxMessages=${MAX_MESSAGES}`, 'GET');
    if (!response.ok) throw new Error(`receive got HTTP ${response.status}`);
    const { messages = [] } = (await response.json()) as { messages?: QueueMessage[] };
    const deadline = Date.now() + retryWindowMs;
    await Promise.all(messages.map(async (message) => {
      const change = parseProjectionChanged(message.body);
      // Malformed: left unacknowledged, so it dead-letters with its evidence.
      if (!change) {
        log.warn?.('[work-graph] malformed projection-changed message left for dead-lettering', { messageId: message.message_id });
        return;
      }
      for (;;) {
        try {
          await withTimeout(options.broadcast(change));
          break;
        } catch (error) {
          if (stopped || Date.now() >= deadline) {
            log.warn?.('[work-graph] projection change not re-broadcast; it will be redelivered', {
              sourceEventId: change.sourceEventId, error: (error as Error).message,
            });
            return;
          }
          await sleep(1_000);
        }
      }
      const ack = await request(`/messages/${encodeURIComponent(message.receipt_handle)}`, 'DELETE').catch(() => null);
      if (!ack?.ok) log.warn?.('[work-graph] projection change acknowledgement failed; a duplicate signal follows', { sourceEventId: change.sourceEventId });
    }));
  }

  const loop = (async () => {
    if (!(await waitForQueue())) return;
    log.info?.(`[work-graph] draining ${decodeURIComponent(queue)}`);
    while (!stopped) {
      try {
        await pass();
      } catch (error) {
        if (stopped) break;
        log.warn?.('[work-graph] projection queue receive failed', { error: (error as Error).message });
        await sleep(1_000);
      }
    }
  })();

  return {
    async stop() {
      stopped = true;
      abort.abort();
      await loop;
    },
  };
}
