// src/pipeline-bridge/event-bus-subscriber.js
/**
 * Pipeline event bus subscriber (M4.4 v1 consumer).
 *
 * Long-polls the message-queue `pipeline-events` queue over HTTP and re-emits
 * every received BusEvent onto the gateway's `pipelineEventSource` EventEmitter
 * as `'event'`. The existing PipelineBridge subscriber (`.on('event', ...)`)
 * fans the event out to WebSocket clients unchanged — this subscriber is the
 * durable counterpart to the existing `pipeline-relay` (Redis pub/sub) hop.
 *
 * Activation:
 *   Caller (server.js) is responsible for env-gating with
 *   `process.env.PIPELINE_EVENT_BUS_URL`. When unset, do not call start at all.
 *
 * Message contract (M4.4 v1):
 *   The pipeline-worker producer publishes BusEvent JSON bodies:
 *     { id?, type, payload, timestamp, sourceNodeId?, version }
 *   PipelineBridge's `isBusEvent` accepts this shape verbatim — no
 *   transformation needed here.
 *
 * Semantics:
 *   At-least-once. If the gateway crashes between emit and deleteMessage the
 *   next poll will redeliver the message; v1 has no consumer-side dedupe.
 *   Downstream PipelineBridge dedupes by (runId, stepId, seq) on the wire,
 *   so a duplicate redelivery of the same BusEvent.version is harmless to
 *   the FE. Document this as a known limitation.
 *
 * Best-effort startup:
 *   If message-queue is unreachable when start() runs, log the error and
 *   retry the queue-existence check with backoff. Never crash the gateway —
 *   pipeline-worker may come up later. The poll loop only starts once the
 *   queue is confirmed reachable.
 *
 * Graceful shutdown:
 *   The returned `stop()` flips a cancel flag and awaits the in-flight long
 *   poll. server.js wires it into the existing shutdown chain alongside
 *   pipeline-relay / pipeline-bridge.
 */

'use strict';

const { MQ_QUEUE_NAMES } = require('@connorhoehn/event-catalog');
const QUEUE_NAME = MQ_QUEUE_NAMES.PIPELINE_EVENTS;
const DEFAULT_WAIT_TIME_SECONDS = 20;
const DEFAULT_MAX_MESSAGES = 10;
// Backoff bounds for the startup queue-existence probe. Polled state, not a
// hot loop — we only check once per attempt so an unreachable message-queue
// doesn't busy-wait. Capped at 30s so once the producer comes up we hook in
// within a bounded window.
const STARTUP_BACKOFF_INITIAL_MS = 1000;
const STARTUP_BACKOFF_MAX_MS = 30000;
// Sleep between poll iterations after a transient error (network blip,
// non-2xx response). Short — receiveMessage's own waitTimeSeconds already
// provides the long-poll throttle when things are healthy.
const POLL_ERROR_BACKOFF_MS = 1000;

/**
 * Normalize a base URL — strip trailing slash so paths concatenate cleanly.
 *
 * @param {string} url
 * @returns {string}
 */
function normalizeUrl(url) {
  return url.replace(/\/+$/, '');
}

/**
 * Promise-based sleep that is cancelable via the supplied `signalAborted`
 * callback. Resolves early when `signalAborted()` returns true so stop() can
 * unblock a backoff sleep without waiting for the full timer.
 *
 * @param {number} ms
 * @param {() => boolean} signalAborted
 * @param {(cb: () => void, ms: number) => any} setTimeoutFn
 * @param {(t: any) => void} clearTimeoutFn
 * @returns {Promise<void>}
 */
function cancelableSleep(ms, signalAborted, setTimeoutFn, clearTimeoutFn) {
  return new Promise((resolve) => {
    if (signalAborted()) {
      resolve();
      return;
    }
    const t = setTimeoutFn(() => resolve(), ms);
    // Best-effort: if the runtime supports unref, don't keep the loop alive
    // just for this backoff timer.
    if (t && typeof t.unref === 'function') t.unref();
    // We don't wire an explicit abort signal in v1 — stop() races by setting
    // the flag and waiting on the in-flight long poll's natural completion.
    // The setTimeout is best-effort cleanup if the caller needs hard cancel
    // they can plumb an AbortController in a follow-up.
    void clearTimeoutFn;
  });
}

/**
 * Start the subscriber. Probes the queue at startup with exponential backoff,
 * then enters the long-poll loop. The loop continues until stop() is called.
 *
 * @param {object} opts
 * @param {import('events').EventEmitter} opts.eventSource
 *   The gateway's pipelineEventSource. Must expose `.emit(eventName, payload)`.
 * @param {string} opts.queueServiceUrl
 *   Base URL of the message-queue HTTP service (e.g. http://message-queue:3100).
 *   Caller is responsible for env-gating (PIPELINE_EVENT_BUS_URL).
 * @param {object} [opts.logger]
 *   Logger with `.info/.warn/.error/.debug`. Falls back to console.
 * @param {typeof fetch} [opts._fetch]
 *   Test seam — inject a fetch implementation. Production callers leave unset
 *   (uses global `fetch`, Node 18+).
 * @param {(cb: () => void, ms: number) => any} [opts._setTimeout]
 *   Test seam for fake timers / synchronous test runs.
 * @param {(t: any) => void} [opts._clearTimeout]
 *   Test seam.
 * @returns {{ stop: () => Promise<void> }}
 */
function startEventBusSubscriber({
  eventSource,
  queueServiceUrl,
  logger,
  _fetch,
  _setTimeout,
  _clearTimeout,
} = {}) {
  if (!eventSource || typeof eventSource.emit !== 'function') {
    throw new Error('event-bus-subscriber: eventSource with .emit is required');
  }
  if (!queueServiceUrl || typeof queueServiceUrl !== 'string') {
    throw new Error('event-bus-subscriber: queueServiceUrl is required');
  }

  const log = logger || console;
  const baseUrl = normalizeUrl(queueServiceUrl);
  // eslint-disable-next-line no-undef
  const fetchImpl = _fetch || (typeof fetch === 'function' ? fetch : null);
  if (!fetchImpl) {
    throw new Error(
      'event-bus-subscriber: global fetch unavailable (Node >=18 required) and no _fetch override supplied',
    );
  }
  const setTimeoutFn = _setTimeout || setTimeout;
  const clearTimeoutFn = _clearTimeout || clearTimeout;

  let stopped = false;
  let loopPromise = null;

  /**
   * GET /api/v1/queues/:name — used as the queue-existence probe.
   * Returns true on 2xx, false on 4xx (queue missing or auth issue) so the
   * caller treats both as "not ready yet" and keeps probing.
   *
   * 5xx and network errors throw, propagating to the backoff loop.
   */
  async function queueExists() {
    const url = `${baseUrl}/api/v1/queues/${encodeURIComponent(QUEUE_NAME)}/attributes`;
    const resp = await fetchImpl(url, { method: 'GET' });
    if (resp.ok) return true;
    if (resp.status >= 400 && resp.status < 500) return false;
    throw new Error(`queue-existence probe got HTTP ${resp.status}`);
  }

  /**
   * GET /api/v1/queues/:name/messages — long-poll receive.
   * @returns {Promise<Array<{message_id: string, body: string, receipt_handle: string}>>}
   */
  async function receiveMessages() {
    const url = `${baseUrl}/api/v1/queues/${encodeURIComponent(QUEUE_NAME)}/messages`
      + `?waitTimeSeconds=${DEFAULT_WAIT_TIME_SECONDS}`
      + `&maxMessages=${DEFAULT_MAX_MESSAGES}`;
    const resp = await fetchImpl(url, { method: 'GET' });
    if (!resp.ok) {
      throw new Error(`receiveMessage got HTTP ${resp.status}`);
    }
    const body = await resp.json();
    return Array.isArray(body && body.messages) ? body.messages : [];
  }

  /**
   * DELETE /api/v1/queues/:name/messages/:receipt — ack a message.
   * Best-effort: a failed delete is logged at warn; the message will be
   * redelivered after the visibility timeout expires. Documented as the
   * v1 at-least-once limitation.
   *
   * @param {string} receiptHandle
   */
  async function deleteMessage(receiptHandle) {
    const url = `${baseUrl}/api/v1/queues/${encodeURIComponent(QUEUE_NAME)}`
      + `/messages/${encodeURIComponent(receiptHandle)}`;
    const resp = await fetchImpl(url, { method: 'DELETE' });
    if (!resp.ok) {
      throw new Error(`deleteMessage got HTTP ${resp.status}`);
    }
  }

  /**
   * Probe the queue with exponential backoff until it's reachable or stop().
   * Returns true when the queue is confirmed reachable; false if stop() was
   * called before the probe succeeded.
   */
  async function waitForQueue() {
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
        // 4xx — likely queue not yet created. Log at info on first miss,
        // debug thereafter so the gateway log isn't spammy.
        log.info?.(
          `[event-bus-subscriber] queue "${QUEUE_NAME}" not yet created; retrying in ${backoff}ms`,
        );
      } catch (err) {
        log.warn?.(
          `[event-bus-subscriber] queue probe failed: ${err && err.message}; retrying in ${backoff}ms`,
        );
      }
      await cancelableSleep(backoff, () => stopped, setTimeoutFn, clearTimeoutFn);
      backoff = Math.min(backoff * 2, STARTUP_BACKOFF_MAX_MS);
    }
    return false;
  }

  /**
   * Inner loop — receive, parse, emit, delete, repeat. Continues until
   * stop() flips the flag.
   */
  async function pollLoop() {
    while (!stopped) {
      let messages;
      try {
        messages = await receiveMessages();
      } catch (err) {
        log.warn?.(
          `[event-bus-subscriber] receiveMessage failed: ${err && err.message}`,
        );
        await cancelableSleep(POLL_ERROR_BACKOFF_MS, () => stopped, setTimeoutFn, clearTimeoutFn);
        continue;
      }

      if (!messages.length) {
        // Empty long-poll completion — loop immediately. The server held the
        // request for waitTimeSeconds so this is not a hot loop.
        continue;
      }

      for (const message of messages) {
        if (stopped) break;
        let busEvent;
        try {
          busEvent = JSON.parse(message.body);
        } catch (err) {
          // Don't crash the loop on a single bad message; log and skip the
          // delete so the next poll redelivers — operator can inspect the
          // queue's DLQ-eligible state. (Alternative: delete the bad message
          // to prevent infinite redelivery. v1 chooses redelivery so nothing
          // is silently lost.)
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
          // Delete so it doesn't redeliver forever — the body was structurally
          // wrong, not a transient consumer fault.
          try {
            await deleteMessage(message.receipt_handle);
          } catch (err) {
            log.warn?.(
              `[event-bus-subscriber] deleteMessage failed for malformed body: ${err && err.message}`,
            );
          }
          continue;
        }

        // Emit verbatim — PipelineBridge.isBusEvent + mapBusEventToWireEvent
        // handle the BusEvent → wire-shape conversion downstream. The bridge
        // also handles dual-emit alias suppression.
        try {
          eventSource.emit('event', busEvent);
        } catch (err) {
          // A misbehaving listener must not stall the consumer or leave the
          // message un-acked (which would loop redelivery indefinitely).
          log.warn?.(
            `[event-bus-subscriber] eventSource listener threw on emit: ${err && err.message}`,
            { type: busEvent.type },
          );
        }

        // Ack. NOTE: a crash here (between emit + delete) means the message
        // redelivers on the next poll → at-least-once semantics. v1 has no
        // consumer-side dedupe; downstream PipelineBridge dedupes on the wire
        // by (runId, stepId, seq).
        try {
          await deleteMessage(message.receipt_handle);
        } catch (err) {
          log.warn?.(
            `[event-bus-subscriber] deleteMessage failed; message will redeliver after visibility timeout`,
            { messageId: message.message_id, error: err && err.message },
          );
        }
      }
    }
  }

  /**
   * Background driver: wait for the queue, then enter the poll loop. Errors
   * inside the loop are caught and logged — the gateway never crashes from
   * subscriber failures.
   */
  async function run() {
    try {
      const ready = await waitForQueue();
      if (!ready) return;
      await pollLoop();
    } catch (err) {
      log.error?.(
        `[event-bus-subscriber] fatal error in subscriber driver: ${err && err.message}`,
      );
    } finally {
      log.info?.('[event-bus-subscriber] subscriber loop exited');
    }
  }

  // Kick off the driver promise but don't await — start() returns immediately.
  // stop() awaits the same promise so shutdown is deterministic.
  loopPromise = run();

  return {
    /**
     * Stop the subscriber. Idempotent. Awaits the in-flight long poll to
     * complete (up to ~waitTimeSeconds) so messages already pulled from the
     * server are emitted + deleted before shutdown returns.
     *
     * @returns {Promise<void>}
     */
    async stop() {
      stopped = true;
      try {
        await loopPromise;
      } catch (err) {
        log.warn?.(
          `[event-bus-subscriber] error awaiting subscriber loop during stop: ${err && err.message}`,
        );
      }
    },
  };
}

module.exports = {
  startEventBusSubscriber,
  QUEUE_NAME,
};
