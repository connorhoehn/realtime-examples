// src/sync/writeback-dispatcher.ts
//
// Bidirectional sync dispatcher (Agent F slice — see
// .planning/AGENTIC_ETL_VISION.md §D).
//
// Responsibilities (and ONLY these):
//
//   1. Subscribe to the gateway-side EventBus (an EventEmitter or any
//      object exposing `.on('event', handler)`) — same pattern as
//      PipelineBridge / IngestBridge.
//
//   2. For each CRDT step-completed event whose document has a known
//      SyncCursorEntry mapping (i.e. it was originally ingested from
//      somewhere), build a `WriteBackChange` and persist it to
//      `pipeline-writeback-events` in `pending` state.
//
//   3. Look up the appropriate WriteBackDriver via the
//      WriteBackDriverRegistry, keyed by the originating source's
//      `type` field. If no driver is registered, fall back to the
//      provided default stub.
//
//   4. Invoke driver.push(change). On `ack` → mark the row acked. On
//      `conflict` → write a row to `pipeline-writeback-conflicts` and
//      mark the event as `conflict`. On `error` → mark as `failed`.
//
// Hard non-goals (per Agent F's scope):
//   - The dispatcher does NOT implement any driver logic. Drivers come
//     from other agents (Drive/Confluence/Jira/…).
//   - The dispatcher does NOT touch the pipeline engine or other
//     connectors directly.
//   - The dispatcher does NOT retry on its own — retries will land in
//     a follow-up cron worker that drains `failed` rows from the GSI.

import { isWriteBackChange, VALID_CHANGE_KINDS } from './writeback-types';
import type {
  WriteBackChange,
  WriteBackDriver,
  WriteBackDriverRegistry,
  WriteBackDriverPushResult,
  WriteBackEventRow,
} from './writeback-types';

// Lazy-required so this module remains importable in unit-test contexts
// that never wire the prom registry. (Same pattern the in-tree
// call-service.ts used before the realtime-modules swap.)
let _metricsModule: any;
function _recordWritebackOutcome(outcome: string): void {
  if (_metricsModule === undefined) {
    try {
      // eslint-disable-next-line global-require
      _metricsModule = require('../observability/metrics');
    } catch (_e) {
      _metricsModule = null;
    }
  }
  if (_metricsModule && typeof _metricsModule.recordWritebackOutcome === 'function') {
    _metricsModule.recordWritebackOutcome(outcome);
  }
}

/**
 * SyncCursorLookup is the slim interface the dispatcher needs from the
 * ingest subsystem — we don't import SyncCursorRepository directly to
 * keep gateway → social-api decoupled. Whoever wires the dispatcher in
 * server.js passes a thin adapter (Redis cache, REST, in-process call).
 */
export interface SyncCursorLookup {
  resolveByDocumentId(documentId: string): Promise<{
    sourceId: string;
    filePath: string;
    sourceType: string;
  } | null>;
}

interface EventRepo {
  createPending(change: WriteBackChange, extra?: { driverKind?: string }): Promise<WriteBackEventRow>;
  updateStatus(eventId: string, update: Record<string, any>): Promise<void>;
}

interface ConflictRepo {
  recordConflict(input: Record<string, any>): Promise<{ conflictId: string }>;
}

interface DispatcherStats {
  received: number;
  ignoredNoMapping: number;
  ignoredMalformed: number;
  dispatched: number;
  acked: number;
  conflicts: number;
  errors: number;
}

export class WriteBackDispatcher {
  eventSource: any;
  syncCursorLookup: SyncCursorLookup;
  driverRegistry: WriteBackDriverRegistry;
  eventRepo: EventRepo;
  conflictRepo: ConflictRepo;
  defaultDriver: WriteBackDriver | null;
  logger: Console;
  eventTypeFilter: string;

  private _started: boolean;
  private _boundHandler: (evt: any) => void;
  private _stats: DispatcherStats;
  private _inFlight: Set<Promise<void>>;

  constructor(opts: {
    eventSource: any;
    syncCursorLookup: SyncCursorLookup;
    driverRegistry: WriteBackDriverRegistry;
    eventRepo: EventRepo;
    conflictRepo: ConflictRepo;
    defaultDriver?: WriteBackDriver;
    logger?: Console;
    eventTypeFilter?: string;
  }) {
    if (!opts || !opts.eventSource) {
      throw new Error('WriteBackDispatcher: eventSource is required');
    }
    if (!opts.syncCursorLookup || typeof opts.syncCursorLookup.resolveByDocumentId !== 'function') {
      throw new Error('WriteBackDispatcher: syncCursorLookup.resolveByDocumentId is required');
    }
    if (!opts.driverRegistry || typeof opts.driverRegistry.get !== 'function') {
      throw new Error('WriteBackDispatcher: driverRegistry is required');
    }
    if (!opts.eventRepo || typeof opts.eventRepo.createPending !== 'function') {
      throw new Error('WriteBackDispatcher: eventRepo is required');
    }
    if (!opts.conflictRepo || typeof opts.conflictRepo.recordConflict !== 'function') {
      throw new Error('WriteBackDispatcher: conflictRepo is required');
    }

    this.eventSource = opts.eventSource;
    this.syncCursorLookup = opts.syncCursorLookup;
    this.driverRegistry = opts.driverRegistry;
    this.eventRepo = opts.eventRepo;
    this.conflictRepo = opts.conflictRepo;
    this.defaultDriver = opts.defaultDriver || null;
    this.logger = opts.logger || console;
    this.eventTypeFilter = opts.eventTypeFilter || 'crdt.step.completed';

    this._started = false;
    this._boundHandler = this._handleEvent.bind(this);

    // Counters surfaced by getStats() for /health.
    this._stats = {
      received: 0,
      ignoredNoMapping: 0,
      ignoredMalformed: 0,
      dispatched: 0,
      acked: 0,
      conflicts: 0,
      errors: 0,
    };

    // Concurrency tracking — useful for graceful shutdown tests.
    this._inFlight = new Set();
  }

  /**
   * Subscribe to the event source. Idempotent.
   */
  start(): void {
    if (this._started) return;
    if (typeof this.eventSource.on !== 'function') {
      throw new Error('WriteBackDispatcher: eventSource must expose .on(event, handler)');
    }
    this.eventSource.on('event', this._boundHandler);
    this._started = true;
    this.logger.info?.('[writeback-dispatcher] started', {
      eventTypeFilter: this.eventTypeFilter,
      registeredKinds: this.driverRegistry.list ? this.driverRegistry.list() : [],
    });
  }

  /**
   * Unsubscribe and wait for in-flight dispatches to settle.
   */
  async stop(): Promise<void> {
    if (!this._started) return;
    try {
      if (typeof this.eventSource.off === 'function') {
        this.eventSource.off('event', this._boundHandler);
      } else if (typeof this.eventSource.removeListener === 'function') {
        this.eventSource.removeListener('event', this._boundHandler);
      }
    } catch (err: any) {
      this.logger.warn?.('[writeback-dispatcher] error during unsubscribe', err?.message || err);
    }
    this._started = false;
    if (this._inFlight.size > 0) {
      await Promise.allSettled(Array.from(this._inFlight));
    }
    this.logger.info?.('[writeback-dispatcher] stopped');
  }

  getStats(): object {
    return { ...this._stats, inFlight: this._inFlight.size };
  }

  /**
   * Internal — receives every event from the source. Filters to the
   * configured CRDT step-completed event type and kicks off
   * dispatch. Errors inside dispatch are swallowed at this boundary so
   * one bad event doesn't take the listener down.
   */
  _handleEvent(evt: { type?: string; eventType?: string; payload?: any }): void {
    if (!evt || typeof evt !== 'object') return;
    const eventType = evt.eventType || evt.type;
    if (eventType !== this.eventTypeFilter) return;

    this._stats.received += 1;
    const payload = evt.payload && typeof evt.payload === 'object' ? evt.payload : null;
    if (!payload || typeof payload.documentId !== 'string') {
      this._stats.ignoredMalformed += 1;
      _recordWritebackOutcome('ignored');
      this.logger.warn?.('[writeback-dispatcher] event missing documentId — dropping', { eventType });
      return;
    }

    const promise: Promise<void> = this._dispatch(payload).catch((err: any) => {
      // Dispatch errors are recorded inside _dispatch; this catch is the
      // ultimate backstop so we don't leak unhandled rejections out of
      // the EventEmitter callback.
      this._stats.errors += 1;
      _recordWritebackOutcome('error');
      this.logger.error?.('[writeback-dispatcher] unhandled dispatch error', err?.message || err);
    });

    this._inFlight.add(promise);
    promise.finally(() => this._inFlight.delete(promise));
  }

  /**
   * Resolve mapping → build WriteBackChange → pick driver → push →
   * persist outcome.
   */
  async _dispatch(payload: {
    documentId: string;
    changeKind?: string;
    payload?: unknown;
    baseRevision?: string | null;
    at?: string;
  }): Promise<void> {
    const cursor = await this.syncCursorLookup.resolveByDocumentId(payload.documentId);
    if (!cursor) {
      // Document was created platform-side — nothing to write back to.
      this._stats.ignoredNoMapping += 1;
      _recordWritebackOutcome('ignored');
      this.logger.debug?.('[writeback-dispatcher] no source mapping for document — skipping', {
        documentId: payload.documentId,
      });
      return;
    }

    const change: WriteBackChange = {
      documentId: payload.documentId,
      sourceId: cursor.sourceId,
      sourcePath: cursor.filePath,
      changeKind: VALID_CHANGE_KINDS.includes(payload.changeKind as string)
        ? (payload.changeKind as WriteBackChange['changeKind'])
        : 'edit',
      payload: payload.payload === undefined ? null : payload.payload,
      baseRevision: payload.baseRevision == null ? null : String(payload.baseRevision),
      at: payload.at || new Date().toISOString(),
    };

    if (!isWriteBackChange(change)) {
      this._stats.ignoredMalformed += 1;
      _recordWritebackOutcome('ignored');
      this.logger.warn?.('[writeback-dispatcher] dropping malformed change after assembly', { change });
      return;
    }

    // Pick the driver. Fall back to the default stub when nothing is
    // registered for the source type — the operator UI still needs an
    // event-log row so the conflict / activity views render.
    const driver = this.driverRegistry.get(cursor.sourceType) || this.defaultDriver;
    const driverKind = driver ? driver.kind : null;

    let row: WriteBackEventRow;
    try {
      row = await this.eventRepo.createPending(change, { driverKind: driverKind || undefined });
    } catch (err: any) {
      // Persistence failure is fatal — without a row we have nowhere to
      // record outcome. Bubble up to the EventEmitter catch.
      throw new Error(`writeback-event persistence failed: ${err?.message || err}`);
    }

    if (!driver) {
      // No driver and no default — record the event in `pending` and
      // let an out-of-band registration / replay pick it up. This is
      // the failure-mode for connectors that exist read-only.
      this.logger.warn?.('[writeback-dispatcher] no driver registered for source type — event left pending', {
        eventId: row.eventId,
        sourceType: cursor.sourceType,
      });
      return;
    }

    this._stats.dispatched += 1;
    await this.eventRepo.updateStatus(row.eventId, {
      status: 'in_flight',
      incrementAttempts: 1,
      driverKind,
    });

    let result: WriteBackDriverPushResult | null = null;
    try {
      result = await driver.push(change);
    } catch (err: any) {
      this._stats.errors += 1;
      _recordWritebackOutcome('error');
      await this.eventRepo.updateStatus(row.eventId, {
        status: 'failed',
        lastError: err?.message || String(err),
      });
      this.logger.error?.('[writeback-dispatcher] driver.push threw', {
        eventId: row.eventId,
        kind: driverKind,
        error: err?.message || err,
      });
      return;
    }

    if (!result || typeof result !== 'object') {
      this._stats.errors += 1;
      _recordWritebackOutcome('error');
      await this.eventRepo.updateStatus(row.eventId, {
        status: 'failed',
        lastError: 'driver returned non-object result',
      });
      return;
    }

    if (result.status === 'ack') {
      this._stats.acked += 1;
      _recordWritebackOutcome('acked');
      await this.eventRepo.updateStatus(row.eventId, { status: 'acked' });
      return;
    }

    if (result.status === 'conflict') {
      this._stats.conflicts += 1;
      _recordWritebackOutcome('conflict');
      await this.conflictRepo.recordConflict({
        eventId: row.eventId,
        documentId: change.documentId,
        sourceId: change.sourceId,
        sourcePath: change.sourcePath,
        expectedRevision: result.expectedRevision ?? change.baseRevision,
        remoteRevision: result.remoteRevision || 'unknown',
        localPayload: change.payload,
        remotePayload: result.remotePayload,
      });
      await this.eventRepo.updateStatus(row.eventId, { status: 'conflict' });
      return;
    }

    // status === 'error' or unknown
    this._stats.errors += 1;
    _recordWritebackOutcome('error');
    await this.eventRepo.updateStatus(row.eventId, {
      status: 'failed',
      lastError: result.message || `driver error code=${result.code || 'unknown'}`,
    });
  }
}
