// src/sync/writeback-retry-worker.ts
//
// Periodic retry worker that drains `failed` rows from the writeback
// event GSI (status-index). Each cycle pulls a bounded batch, re-pushes
// each row through its registered driver, and updates the status.
//
// This fulfils the follow-up deferred in src/sync/writeback-dispatcher.ts:32.
//
// Usage:
//   const worker = new WriteBackRetryWorker({ eventRepo, driverRegistry, logger });
//   worker.start(30_000);  // drain every 30 s
//   // on shutdown:
//   worker.stop();

import type { WriteBackChange, WriteBackChangeKind, WriteBackDriverRegistry } from './writeback-types';
import { PeriodicSweep } from 'distributed-core';

const DEFAULT_MAX_RETRIES = 5;
const DEFAULT_BATCH_SIZE  = 25;

interface RetryEventRepo {
  listByStatus(
    status: string,
    opts?: { limit?: number },
  ): Promise<Array<Record<string, unknown> | null>>;
  updateStatus(eventId: string, update: Record<string, unknown>): Promise<void>;
}

interface DrainResult {
  processed: number;
  acked: number;
  conflicts: number;
  failures: number;
  skipped: number;
}

interface RetryStats {
  drains: number;
  retried: number;
  acked: number;
  conflicts: number;
  reFailures: number;
  maxRetriesSkipped: number;
  noDriverSkipped: number;
}

export class WriteBackRetryWorker {
  private readonly eventRepo:      RetryEventRepo;
  private readonly driverRegistry: WriteBackDriverRegistry;
  private readonly logger:         Console;
  private readonly maxRetries:     number;
  private readonly batchSize:      number;
  // Wave 8 Phase 1: was `ReturnType<typeof setInterval> | null`; swapped to
  // DC's PeriodicSweep primitive which adds overlap protection (a drain that
  // starts while the previous drain is still in flight is skipped, not
  // queued) and unref'd timers on top of the existing try/catch error path.
  private _timer: PeriodicSweep | null = null;
  private readonly _stats: RetryStats = {
    drains:             0,
    retried:            0,
    acked:              0,
    conflicts:          0,
    reFailures:         0,
    maxRetriesSkipped:  0,
    noDriverSkipped:    0,
  };

  constructor(opts: {
    eventRepo:      RetryEventRepo;
    driverRegistry: WriteBackDriverRegistry;
    logger?:        Console;
    maxRetries?:    number;
    batchSize?:     number;
  }) {
    if (!opts.eventRepo)      throw new Error('WriteBackRetryWorker: eventRepo is required');
    if (!opts.driverRegistry) throw new Error('WriteBackRetryWorker: driverRegistry is required');
    this.eventRepo      = opts.eventRepo;
    this.driverRegistry = opts.driverRegistry;
    this.logger         = opts.logger ?? console;
    this.maxRetries     = opts.maxRetries ?? DEFAULT_MAX_RETRIES;
    this.batchSize      = opts.batchSize  ?? DEFAULT_BATCH_SIZE;
  }

  /**
   * Drain one batch of `failed` rows. Safe to call manually or
   * periodically via start().
   */
  async drain(): Promise<DrainResult> {
    this._stats.drains += 1;
    const rows = (await this.eventRepo.listByStatus('failed', { limit: this.batchSize }))
      .filter((r): r is Record<string, unknown> => r !== null);

    let acked = 0, conflicts = 0, failures = 0, skipped = 0;

    for (const row of rows) {
      const eventId    = row.eventId    as string;
      const driverKind = row.driverKind as string | null;
      const attempts   = typeof row.attempts === 'number' ? row.attempts : 0;

      if (attempts >= this.maxRetries) {
        this.logger.warn?.('[writeback-retry] max retries reached, skipping', { eventId, attempts });
        this._stats.maxRetriesSkipped += 1;
        skipped += 1;
        continue;
      }

      const driver = driverKind ? this.driverRegistry.get(driverKind) : null;
      if (!driver) {
        this.logger.warn?.('[writeback-retry] no driver for kind, skipping', { eventId, driverKind });
        this._stats.noDriverSkipped += 1;
        skipped += 1;
        continue;
      }

      const change: WriteBackChange = {
        documentId:   row.documentId   as string,
        sourceId:     row.sourceId     as string,
        sourcePath:   row.sourcePath   as string,
        changeKind:   row.changeKind   as WriteBackChangeKind,
        payload:      row.payload,
        baseRevision: (row.baseRevision as string | null) ?? null,
        at:           row.at           as string,
      };

      this._stats.retried += 1;
      let pushStatus: 'ack' | 'conflict' | 'error';
      let errorMsg: string | null = null;

      try {
        const result = await driver.push(change);
        pushStatus = result.status;
        if (result.status === 'error') errorMsg = result.message ?? null;
      } catch (err: any) {
        pushStatus = 'error';
        errorMsg   = err?.message ? String(err.message).slice(0, 1000) : String(err);
      }

      if (pushStatus === 'ack') {
        await this.eventRepo.updateStatus(eventId, { status: 'acked', incrementAttempts: 1 });
        this._stats.acked += 1;
        acked += 1;
      } else if (pushStatus === 'conflict') {
        await this.eventRepo.updateStatus(eventId, { status: 'conflict', incrementAttempts: 1 });
        this._stats.conflicts += 1;
        conflicts += 1;
      } else {
        await this.eventRepo.updateStatus(eventId, {
          status: 'failed', lastError: errorMsg, incrementAttempts: 1,
        });
        this._stats.reFailures += 1;
        failures += 1;
      }
    }

    this.logger.info?.('[writeback-retry] drain complete', {
      processed: rows.length, acked, conflicts, failures, skipped,
    });
    return { processed: rows.length, acked, conflicts, failures, skipped };
  }

  /** Start a periodic drain timer. Idempotent. */
  start(intervalMs: number): void {
    if (this._timer) return;
    // Wave 8 Phase 1: PeriodicSweep replaces the bare `setInterval` + `.catch`
    // pattern. It additionally guarantees that a slow drain cannot overlap
    // with the next scheduled tick (the next tick is skipped, not queued),
    // and the underlying timer is unref'd so it never blocks process exit.
    this._timer = new PeriodicSweep({
      intervalMs,
      fn: () => this.drain().then(() => undefined),
      runOnStart: false,
      onError: (err: unknown) => {
        const msg = err && (err as any).message;
        this.logger.error?.('[writeback-retry] drain error', msg || err);
      },
    });
    this._timer.start();
  }

  /** Stop the periodic drain timer. Idempotent. Does not wait for in-flight drain. */
  stop(): void {
    if (!this._timer) return;
    // Fire-and-forget: PeriodicSweep.stop() returns a Promise that resolves
    // after any in-flight drain settles, but the public contract here is
    // "does not wait for in-flight drain" — preserve that by not awaiting.
    void this._timer.stop();
    this._timer = null;
  }

  /** Read-only snapshot of lifetime counters. */
  getStats(): RetryStats {
    return { ...this._stats };
  }
}
