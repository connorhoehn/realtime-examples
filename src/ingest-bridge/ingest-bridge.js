// ingest-bridge/ingest-bridge.js
/**
 * IngestBridge — subscribes to an ingest event source and forwards each
 * event over the gateway's WebSocket via IngestService.emitEvent.
 *
 * Mirrors the PipelineBridge pattern:
 *   - eventSource is a Node EventEmitter that emits 'event' with IngestEvent payloads
 *   - Each event is broadcast to `ingest:progress` (firehose)
 *   - Events with a sourceId are also broadcast to `ingest:source:{sourceId}` (per-source)
 *
 * Channel fan-out:
 *   - `ingest:progress`            — every ingest event (firehose)
 *   - `ingest:source:{sourceId}`   — when event.sourceId is present
 */

class IngestBridge {
  /**
   * @param {object} opts
   * @param {import('events').EventEmitter} opts.eventSource
   *   Source that emits ingest events via `.on('event', handler)`.
   * @param {object} opts.ingestService
   *   Gateway IngestService instance with `.emitEvent(channel, event)`.
   * @param {object} [opts.logger]
   *   Optional logger with `.info/.warn/.error/.debug` methods. Falls back to console.
   */
  constructor({ eventSource, ingestService, logger } = {}) {
    if (!eventSource) {
      throw new Error('IngestBridge: eventSource is required');
    }
    if (!ingestService || typeof ingestService.emitEvent !== 'function') {
      throw new Error('IngestBridge: ingestService with .emitEvent is required');
    }

    this.eventSource = eventSource;
    this.ingestService = ingestService;
    this.logger = logger || console;

    this._started = false;
    this._boundHandler = this._handleEvent.bind(this);

    // Timestamp of the most recent event relayed (for health endpoint).
    this._lastEventAt = null;
  }

  /**
   * Subscribe to the event source. Safe to call once — subsequent calls are no-ops.
   */
  start() {
    if (this._started) {
      this.logger.warn?.('[ingest-bridge] start() called but bridge already started');
      return;
    }

    if (typeof this.eventSource.on !== 'function') {
      throw new Error('IngestBridge: eventSource must expose on(event, handler)');
    }

    this.eventSource.on('event', this._boundHandler);
    this._started = true;
    this.logger.info?.('[ingest-bridge] started');
  }

  /**
   * Unsubscribe from the event source. Idempotent.
   */
  stop() {
    if (!this._started) return;

    try {
      if (typeof this.eventSource.off === 'function') {
        this.eventSource.off('event', this._boundHandler);
      } else if (typeof this.eventSource.removeListener === 'function') {
        this.eventSource.removeListener('event', this._boundHandler);
      }
    } catch (err) {
      this.logger.warn?.('[ingest-bridge] error during stop()', err?.message || err);
    }

    this._started = false;
    this.logger.info?.('[ingest-bridge] stopped');
  }

  /**
   * Internal: fan out a single ingest event to the appropriate WS channels.
   * @param {object} event - IngestEvent from the ingest engine
   */
  _handleEvent(event) {
    if (!event || typeof event !== 'object') {
      this.logger.warn?.('[ingest-bridge] received malformed event (not an object)', event);
      return;
    }

    if (!event.type || typeof event.type !== 'string') {
      this.logger.warn?.('[ingest-bridge] received event with missing/invalid type', event);
      return;
    }

    this._lastEventAt = Date.now();

    // 1) Firehose channel — every ingest event
    this._emit('ingest:progress', event);

    // 2) Per-source channel (when sourceId is present)
    const sourceId = event.sourceId;
    if (sourceId) {
      this._emit(`ingest:source:${sourceId}`, event);
    }
  }

  /**
   * Public: ms-since-epoch timestamp of the most recent event relayed, or null.
   * @returns {number | null}
   */
  getLastEventAt() {
    return this._lastEventAt;
  }

  /**
   * Internal: safe wrapper around ingestService.emitEvent.
   * @param {string} channel
   * @param {object} event
   */
  _emit(channel, event) {
    try {
      const maybePromise = this.ingestService.emitEvent(channel, event);
      if (maybePromise && typeof maybePromise.catch === 'function') {
        maybePromise.catch((err) => {
          this.logger.error?.(
            `[ingest-bridge] emitEvent rejected for channel=${channel}:`,
            err?.message || err
          );
        });
      }
    } catch (err) {
      this.logger.error?.(
        `[ingest-bridge] emitEvent threw for channel=${channel}:`,
        err?.message || err
      );
    }
  }
}

module.exports = { IngestBridge };
