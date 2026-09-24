// src/pipeline-bridge/event-bus-subscriber.ts
/**
 * Pipeline event bus subscriber.
 *
 * Long-polls the message-queue `pipeline-events` queue over HTTP and re-emits
 * every received BusEvent onto the gateway's `pipelineEventSource` EventEmitter
 * as `'event'`. The existing PipelineBridge subscriber (`.on('event', ...)`)
 * fans the event out to WebSocket clients unchanged — this subscriber is the
 * durable counterpart to the existing `pipeline-relay` (Redis pub/sub) hop.
 */

import { MQ_QUEUE_NAMES } from '@connorhoehn/event-catalog';
import { createServiceRequestHeaders } from '@connorhoehn/service-runtime';

const QUEUE_NAME: string = MQ_QUEUE_NAMES.PIPELINE_EVENTS;
const DEFAULT_WAIT_TIME_SECONDS = 20;
const DEFAULT_MAX_MESSAGES = 10;
const STARTUP_BACKOFF_INITIAL_MS = 1000;
const STARTUP_BACKOFF_MAX_MS = 30000;
const POLL_ERROR_BACKOFF_MS = 1000;

// Receiver-specific secret: each operation binds its method, path and query.
const MQ_SERVICE_AUTH_SECRET = process.env.MQ_SERVICE_AUTH_SECRET?.trim() ? process.env.MQ_SERVICE_AUTH_SECRET : undefined;
const SERVICE_AUTH_SERVICE_ID = (process.env.SERVICE_AUTH_SERVICE_ID || '').trim() || 'realtime-examples';
const signRequest = MQ_SERVICE_AUTH_SECRET ? createServiceRequestHeaders({
  secret: MQ_SERVICE_AUTH_SECRET, serviceId: SERVICE_AUTH_SERVICE_ID, audience: 'message-queue',
}) : undefined;
function buildAuthHeaders(url: string, method: string): Record<string, string> {
  return signRequest?.({ url, method, body: '' }) ?? {};
}

/**
 * Normalize a base URL — strip trailing slash so paths concatenate cleanly.
 */
function normalizeUrl(url: string): string {
  return url.replace(/\/+$/, '');
}

/**
 * Promise-based sleep that is cancelable via the supplied `signalAborted`
 * callback.
 */
function cancelableSleep(
  ms: number,
  signalAborted: () => boolean,
  setTimeoutFn: (cb: () => void, ms: number) => any,
  clearTimeoutFn: (t: any) => void,
): Promise<void> {
  return new Promise((resolve) => {
    if (signalAborted()) {
      resolve();
      return;
    }
    const t = setTimeoutFn(() => resolve(), ms);
    if (t && typeof t.unref === 'function') t.unref();
    void clearTimeoutFn;
  });
}

interface EventBusSubscriberOpts {
  eventSource: any;
  queueServiceUrl: string;
  logger?: any;
  _fetch?: typeof fetch;
  _setTimeout?: (cb: () => void, ms: number) => any;
  _clearTimeout?: (t: any) => void;
}

/**
 * Start the subscriber. Probes the queue at startup with exponential backoff,
 * then enters the long-poll loop.
 *
 * @returns {{ stop: () => Promise<void> }}
 */
function startEventBusSubscriber({
  eventSource,
  queueServiceUrl,
  logger,
  _fetch,
  _setTimeout,
  _clearTimeout,
}: EventBusSubscriberOpts = {} as any): { stop: () => Promise<void> } {
  if (!eventSource || typeof eventSource.emit !== 'function') {
    throw new Error('event-bus-subscriber: eventSource with .emit is required');
  }
  if (!queueServiceUrl || typeof queueServiceUrl !== 'string') {
    throw new Error('event-bus-subscriber: queueServiceUrl is required');
  }

  const log = logger || console;
  const baseUrl = normalizeUrl(queueServiceUrl);
  // eslint-disable-next-line no-undef
  const fetchImpl: typeof fetch = _fetch || (typeof fetch === 'function' ? fetch : null as any);
  if (!fetchImpl) {
    throw new Error(
      'event-bus-subscriber: global fetch unavailable (Node >=18 required) and no _fetch override supplied',
    );
  }
  const setTimeoutFn = _setTimeout || setTimeout;
  const clearTimeoutFn = _clearTimeout || clearTimeout;

  // One-time warn at subscriber boot if service-auth is unconfigured. Logged
  // on the subscriber's logger (not bare console) so test loggers see it and
  // production log pipelines pick it up alongside other subscriber lifecycle
  // lines. Behavior is preserved (unsigned send) — this is a visibility nudge.
  if (!MQ_SERVICE_AUTH_SECRET) {
    log.warn?.(
      '[event-bus-subscriber] MQ_SERVICE_AUTH_SECRET unset — outbound MQ calls will be unsigned',
    );
  }

  let stopped = false;
  let loopPromise: Promise<void> | null = null;

  async function queueExists(): Promise<boolean> {
    const url = `${baseUrl}/api/v1/queues/${encodeURIComponent(QUEUE_NAME)}/attributes`;
    const resp = await fetchImpl(url, { method: 'GET', headers: buildAuthHeaders(url, 'GET'), redirect: 'error' });
    if (resp.ok) return true;
    if (resp.status >= 400 && resp.status < 500) return false;
    throw new Error(`queue-existence probe got HTTP ${resp.status}`);
  }

  async function receiveMessages(): Promise<Array<{ message_id: string; body: string; receipt_handle: string }>> {
    const url = `${baseUrl}/api/v1/queues/${encodeURIComponent(QUEUE_NAME)}/messages`
      + `?waitTimeSeconds=${DEFAULT_WAIT_TIME_SECONDS}`
      + `&maxMessages=${DEFAULT_MAX_MESSAGES}`;
    const resp = await fetchImpl(url, { method: 'GET', headers: buildAuthHeaders(url, 'GET'), redirect: 'error' });
    if (!resp.ok) {
      throw new Error(`receiveMessage got HTTP ${resp.status}`);
    }
    const body = await resp.json() as any;
    return Array.isArray(body && body.messages) ? body.messages : [];
  }

  async function deleteMessage(receiptHandle: string): Promise<void> {
    const url = `${baseUrl}/api/v1/queues/${encodeURIComponent(QUEUE_NAME)}`
      + `/messages/${encodeURIComponent(receiptHandle)}`;
    const resp = await fetchImpl(url, { method: 'DELETE', headers: buildAuthHeaders(url, 'DELETE'), redirect: 'error' });
    if (!resp.ok) {
      throw new Error(`deleteMessage got HTTP ${resp.status}`);
    }
  }

  async function waitForQueue(): Promise<boolean> {
    let backoff = STARTUP_BACKOFF_INITIAL_MS;
    while (!stopped) {
      try {
        const ok = await queueExists();
        if (ok) {
          log.info?.(
            `[event-bus-subscriber] queue "${QUEUE_NAME}" reachable at ${baseUrl}; starting long-poll loop`,
          );
          return true;
        }
        log.info?.(
          `[event-bus-subscriber] queue "${QUEUE_NAME}" not yet created; retrying in ${backoff}ms`,
        );
      } catch (err: any) {
        log.warn?.(
          `[event-bus-subscriber] queue probe failed: ${err && err.message}; retrying in ${backoff}ms`,
        );
      }
      await cancelableSleep(backoff, () => stopped, setTimeoutFn, clearTimeoutFn);
      backoff = Math.min(backoff * 2, STARTUP_BACKOFF_MAX_MS);
    }
    return false;
  }

  async function pollLoop(): Promise<void> {
    while (!stopped) {
      let messages: Array<{ message_id: string; body: string; receipt_handle: string }>;
      try {
        messages = await receiveMessages();
      } catch (err: any) {
        log.warn?.(
          `[event-bus-subscriber] receiveMessage failed: ${err && err.message}`,
        );
        await cancelableSleep(POLL_ERROR_BACKOFF_MS, () => stopped, setTimeoutFn, clearTimeoutFn);
        continue;
      }

      if (!messages.length) {
        continue;
      }

      // Emit the whole batch first, then ack it with parallel DELETEs. Acking
      // each message before emitting the next put event k of a batch behind
      // k-1 DELETE round trips (NFR loop 30). A message is still deleted only
      // after it was emitted; one that fails to delete redelivers after its
      // visibility timeout and the bridge drops the copy by BusEvent id.
      const acks: Array<{ receiptHandle: string; messageId: string; emitted: boolean }> = [];
      for (const message of messages) {
        if (stopped) break;
        let busEvent: any;
        try {
          busEvent = JSON.parse(message.body);
        } catch (err: any) {
          log.error?.(
            `[event-bus-subscriber] failed to parse message body as JSON; leaving on queue for redelivery`,
            { messageId: message.message_id, error: err && err.message },
          );
          continue;
        }

        if (!busEvent || typeof busEvent !== 'object' || typeof busEvent.type !== 'string') {
          log.warn?.(
            `[event-bus-subscriber] message body parsed but lacks .type field; skipping`,
            { messageId: message.message_id },
          );
          acks.push({ receiptHandle: message.receipt_handle, messageId: message.message_id, emitted: false });
          continue;
        }

        try {
          eventSource.emit('event', busEvent);
        } catch (err: any) {
          log.warn?.(
            `[event-bus-subscriber] eventSource listener threw on emit: ${err && err.message}`,
            { type: busEvent.type },
          );
        }
        acks.push({ receiptHandle: message.receipt_handle, messageId: message.message_id, emitted: true });
      }

      await Promise.all(acks.map(async (ack) => {
        try {
          await deleteMessage(ack.receiptHandle);
        } catch (err: any) {
          if (ack.emitted) {
            log.warn?.(
              `[event-bus-subscriber] deleteMessage failed; message will redeliver after visibility timeout`,
              { messageId: ack.messageId, error: err && err.message },
            );
          } else {
            log.warn?.(
              `[event-bus-subscriber] deleteMessage failed for malformed body: ${err && err.message}`,
            );
          }
        }
      }));
    }
  }

  async function run(): Promise<void> {
    try {
      const ready = await waitForQueue();
      if (!ready) return;
      await pollLoop();
    } catch (err: any) {
      log.error?.(
        `[event-bus-subscriber] fatal error in subscriber driver: ${err && err.message}`,
      );
    } finally {
      log.info?.('[event-bus-subscriber] subscriber loop exited');
    }
  }

  loopPromise = run();

  return {
    async stop(): Promise<void> {
      stopped = true;
      try {
        await loopPromise;
      } catch (err: any) {
        log.warn?.(
          `[event-bus-subscriber] error awaiting subscriber loop during stop: ${err && err.message}`,
        );
      }
    },
  };
}

export {
  startEventBusSubscriber,
  QUEUE_NAME,
};
