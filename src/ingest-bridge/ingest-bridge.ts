// ingest-bridge/ingest-bridge.ts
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

interface IngestBridgeOpts {
  eventSource: any;
  ingestService: any;
  logger?: any;
}

class IngestBridge {
  eventSource: any;
  ingestService: any;
  logger: any;

  _started: boolean;
  _boundHandler: (event: any) => void;
  _lastEventAt: number | null;

  constructor({ eventSource, ingestService, logger }: IngestBridgeOpts = {} as any) {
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

    this._lastEventAt = null;
  }

  start(): void {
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

  stop(): void {
    if (!this._started) return;

    try {
      if (typeof this.eventSource.off === 'function') {
        this.eventSource.off('event', this._boundHandler);
      } else if (typeof this.eventSource.removeListener === 'function') {
        this.eventSource.removeListener('event', this._boundHandler);
      }
    } catch (err: any) {
      this.logger.warn?.('[ingest-bridge] error during stop()', err?.message || err);
    }

    this._started = false;
    this.logger.info?.('[ingest-bridge] stopped');
  }

  _handleEvent(event: any): void {
    if (!event || typeof event !== 'object') {
      this.logger.warn?.('[ingest-bridge] received malformed event (not an object)', event);
      return;
    }

    if (!event.type || typeof event.type !== 'string') {
      this.logger.warn?.('[ingest-bridge] received event with missing/invalid type', event);
      return;
    }

    this._lastEventAt = Date.now();

    this._emit('ingest:progress', event);

    const sourceId = event.sourceId;
    if (sourceId) {
      this._emit(`ingest:source:${sourceId}`, event);
    }
  }

  getLastEventAt(): number | null {
    return this._lastEventAt;
  }

  _emit(channel: string, event: object): void {
    try {
      const maybePromise = this.ingestService.emitEvent(channel, event);
      if (maybePromise && typeof maybePromise.catch === 'function') {
        maybePromise.catch((err: any) => {
          this.logger.error?.(
            `[ingest-bridge] emitEvent rejected for channel=${channel}:`,
            err?.message || err
          );
        });
      }
    } catch (err: any) {
      this.logger.error?.(
        `[ingest-bridge] emitEvent threw for channel=${channel}:`,
        err?.message || err
      );
    }
  }
}

export { IngestBridge };
