// src/sync/writeback-driver-registry.ts
//
// In-process registry of WriteBackDriver implementations keyed by
// `source.type` (matches IngestSource.type — 'google-drive', 's3',
// 'local', 'sharepoint', 'webhook', or future connector kinds).
//
// The dispatcher does not own driver lifecycle. Other agents (B
// = Drive, C = Confluence, D = Jira, …) construct their own driver
// instances and call `register(driver)` during bootstrap. The default
// registry is process-local; multi-node deployments will swap this
// for a Redis-backed lookup but the interface is stable.

import type { WriteBackDriver, WriteBackDriverRegistry } from './writeback-types';

/**
 * Default in-memory implementation of WriteBackDriverRegistry. Safe
 * for single-process/single-node deployments (the current gateway).
 */
export class InMemoryWriteBackDriverRegistry implements WriteBackDriverRegistry {
  private _drivers: Map<string, WriteBackDriver>;

  constructor() {
    this._drivers = new Map();
  }

  register(driver: WriteBackDriver): void {
    if (!driver || typeof driver !== 'object') {
      throw new Error('WriteBackDriverRegistry.register: driver is required');
    }
    if (typeof driver.kind !== 'string' || driver.kind.length === 0) {
      throw new Error('WriteBackDriverRegistry.register: driver.kind is required');
    }
    if (typeof driver.push !== 'function') {
      throw new Error('WriteBackDriverRegistry.register: driver.push is required');
    }
    this._drivers.set(driver.kind, driver);
  }

  get(kind: string): WriteBackDriver | null {
    return this._drivers.get(kind) || null;
  }

  list(): string[] {
    return Array.from(this._drivers.keys());
  }

  /** Convenience for tests. */
  clear(): void {
    this._drivers.clear();
  }
}
