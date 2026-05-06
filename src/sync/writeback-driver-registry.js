// src/sync/writeback-driver-registry.js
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

/**
 * @typedef {import('./writeback-types').WriteBackDriver} WriteBackDriver
 * @typedef {import('./writeback-types').WriteBackDriverRegistry} WriteBackDriverRegistry
 */

/**
 * Default in-memory implementation of WriteBackDriverRegistry. Safe
 * for single-process/single-node deployments (the current gateway).
 *
 * @implements {WriteBackDriverRegistry}
 */
class InMemoryWriteBackDriverRegistry {
  constructor() {
    /** @type {Map<string, WriteBackDriver>} */
    this._drivers = new Map();
  }

  /**
   * @param {WriteBackDriver} driver
   */
  register(driver) {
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

  /**
   * @param {string} kind
   * @returns {WriteBackDriver | null}
   */
  get(kind) {
    return this._drivers.get(kind) || null;
  }

  /**
   * @returns {string[]}
   */
  list() {
    return Array.from(this._drivers.keys());
  }

  /** Convenience for tests. */
  clear() {
    this._drivers.clear();
  }
}

module.exports = {
  InMemoryWriteBackDriverRegistry,
};
