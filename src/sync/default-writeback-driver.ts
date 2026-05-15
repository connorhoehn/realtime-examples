// src/sync/default-writeback-driver.ts
//
// Stub driver used when no per-source driver is registered. Real
// drivers are built per-connector by other agents (B/C/D in the
// AGENTIC_ETL_VISION work-breakdown). The default driver makes the
// dispatcher safe to wire up before any connector is bidirectional —
// it logs the change and returns an `ack` so the dispatcher can mark
// the event acked-by-default-stub for visibility.
//
// IMPORTANT: this stub does NOT actually contact any source. It exists
// so the dispatcher's happy path is end-to-end testable from day one.

import type { WriteBackChange, WriteBackDriver, WriteBackDriverPushResult } from './writeback-types';

export class DefaultStubWriteBackDriver implements WriteBackDriver {
  kind: string;
  logger: Console;
  /** For test visibility. */
  observed: WriteBackChange[];

  constructor(opts: { logger?: Console; kind?: string } = {}) {
    this.kind = opts.kind || 'default-stub';
    this.logger = opts.logger || console;
    this.observed = [];
  }

  async push(change: WriteBackChange): Promise<WriteBackDriverPushResult> {
    this.observed.push(change);
    this.logger.info?.('[writeback-stub] would push', {
      documentId: change.documentId,
      sourceId: change.sourceId,
      sourcePath: change.sourcePath,
      changeKind: change.changeKind,
      baseRevision: change.baseRevision,
    });
    // Echo back a synthetic revision so the dispatcher's ack path is exercised.
    return {
      status: 'ack',
      newRevision: `stub-${Date.now()}`,
    };
  }
}
