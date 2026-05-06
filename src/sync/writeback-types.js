// src/sync/writeback-types.js
//
// Type definitions + light runtime guards for the bidirectional sync
// dispatcher (Agent F in .planning/AGENTIC_ETL_VISION.md §D).
//
// This file is the single source of truth for the dispatcher-side event
// shape. It is INTENTIONALLY distinct from the per-driver
// `WriteBackChange` defined in `social-api/src/ingest/adapters/
// writeback-types.ts`:
//
//   - Driver-side WriteBackChange = the argument to driver.push(...).
//     Carries Buffer content + mime type + the source-revision the
//     content was authored against.
//
//   - Dispatcher-side WriteBackChange (this file) = the event log row.
//     Records "platform observed an edit on documentId, originating
//     source S, which the dispatcher will route to a driver."
//     `payload` is opaque — the driver decides how to translate it
//     into its own driver-side WriteBackChange.
//
// Both shapes legitimately exist; the dispatcher hands a translated
// driver-side change to the driver after looking up the route.

/**
 * @typedef {'edit' | 'comment' | 'status' | 'delete'} WriteBackChangeKind
 *
 * `edit`     — CRDT step that mutated document content (the common case).
 * `comment`  — operator left a comment in the platform UI; some sources
 *              (Jira, Confluence) want it pushed back.
 * `status`   — workflow status field changed (Jira "in progress" → "review").
 * `delete`   — document removal initiated platform-side.
 */

/**
 * Dispatcher-level write-back event — the row persisted to the
 * `pipeline-writeback-events` DDB table and the unit handed to a
 * WriteBackDriver by the registry.
 *
 * @typedef {object} WriteBackChange
 * @property {string} documentId            Canonical platform doc id (CRDT channel id).
 * @property {string} sourceId              IngestSource that originated the doc (FK to ingest-sources).
 * @property {string} sourcePath            Path within the source (FK with sourceId into ingest-sync-state).
 * @property {WriteBackChangeKind} changeKind
 * @property {unknown} payload              Opaque change body — JSON Patch, CRDT step, status delta.
 *                                          Drivers decide how to translate this to their own shape.
 * @property {string | null} baseRevision   Source-side revision the change was authored against,
 *                                          or null when unknown. Used for conflict detection.
 * @property {string} at                    ISO8601 timestamp of when the platform observed the change.
 */

/**
 * Persistence-layer wrapping of a WriteBackChange. Adds the eventId,
 * dispatcher status fields, and retry counters.
 *
 * @typedef {object} WriteBackEventRow
 * @property {string} eventId               Generated UUID — DDB hash key.
 * @property {string} documentId            Indexed for list-by-document.
 * @property {string} sourceId
 * @property {string} sourcePath
 * @property {WriteBackChangeKind} changeKind
 * @property {unknown} payload
 * @property {string | null} baseRevision
 * @property {string} at                    Original observation timestamp (ISO).
 * @property {WriteBackEventStatus} status  Dispatcher state machine.
 * @property {string} statusUpdatedAt       ISO — used as the GSI sort key.
 * @property {number} attempts              How many times a driver was called for this row.
 * @property {string | null} lastError      Last driver error message (truncated).
 * @property {string | null} driverKind     The source.type the dispatcher routed to (for audit).
 * @property {number} [ttl]                 Optional epoch-second TTL for old rows.
 */

/**
 * @typedef {'pending' | 'in_flight' | 'acked' | 'conflict' | 'failed' | 'discarded'} WriteBackEventStatus
 *
 * Lifecycle:
 *   pending       — written by dispatcher, not yet handed to a driver.
 *   in_flight     — driver invoked, awaiting result.
 *   acked         — driver returned WriteBackAck.
 *   conflict      — driver returned WriteBackConflict; conflict row written to
 *                   pipeline-writeback-conflicts for operator resolution.
 *   failed        — driver returned WriteBackError or threw; eligible for retry.
 *   discarded     — operator-initiated drop (UI replay screen).
 */

/**
 * Conflict row persisted to `pipeline-writeback-conflicts` for operator UI.
 *
 * @typedef {object} WriteBackConflictRow
 * @property {string} conflictId            UUID — DDB hash key.
 * @property {string} eventId               FK to the originating WriteBackEventRow.
 * @property {string} documentId            Indexed for the per-document Conflicts page.
 * @property {string} sourceId
 * @property {string} sourcePath
 * @property {string | null} expectedRevision   Revision dispatcher attempted to write against.
 * @property {string} remoteRevision        Revision the source actually has now.
 * @property {unknown} localPayload         The platform's pending change.
 * @property {unknown} [remotePayload]      Driver-supplied snapshot of remote (when fetchable).
 * @property {string} detectedAt            ISO timestamp of conflict detection.
 * @property {WriteBackConflictStatus} status
 * @property {string | null} resolvedBy     Operator user id, set on resolution.
 * @property {string | null} resolvedAt
 * @property {'keep-local' | 'keep-remote' | 'manual-merge' | null} resolution
 * @property {number} [ttl]
 */

/**
 * @typedef {'open' | 'resolved' | 'discarded'} WriteBackConflictStatus
 */

/**
 * @typedef {object} WriteBackDriverPushResult
 * @property {'ack' | 'conflict' | 'error'} status
 * @property {string} [newRevision]                 Set when status==='ack'.
 * @property {string} [expectedRevision]            Set when status==='conflict'.
 * @property {string} [remoteRevision]              Set when status==='conflict'.
 * @property {unknown} [remotePayload]              Set when status==='conflict'.
 * @property {string} [code]                        Set when status==='error'.
 * @property {string} [message]                     Set when status==='error'.
 * @property {boolean} [retriable]                  Set when status==='error'.
 */

/**
 * Driver contract from the dispatcher's perspective. Each connector
 * (Drive, Confluence, Jira, …) registers a driver implementation under
 * a kind matching `IngestSource.type`. Drivers translate the
 * dispatcher's WriteBackChange into a source-specific API call.
 *
 * Note: this is the dispatcher-facing facade — the per-connector
 * `WriteBackDriver` interface in social-api/src/ingest/types.ts is
 * stricter (Buffer content, mime type). The registry stub adapter lets
 * either shape be plugged in.
 *
 * @typedef {object} WriteBackDriver
 * @property {string} kind                          Matches IngestSource.type.
 * @property {(change: WriteBackChange) => Promise<WriteBackDriverPushResult>} push
 */

/**
 * The interface other agents implement to hand drivers to the
 * dispatcher. The dispatcher does NOT instantiate connectors — it
 * looks them up by kind via the registry.
 *
 * @typedef {object} WriteBackDriverRegistry
 * @property {(driver: WriteBackDriver) => void} register
 *           Register (or replace) the driver for a given kind.
 * @property {(kind: string) => WriteBackDriver | null} get
 *           Lookup a driver by source kind. Returns null when none registered;
 *           the dispatcher falls back to the default stub in that case.
 * @property {() => string[]} list
 *           Enumerate registered kinds. Used by health endpoints.
 */

const VALID_CHANGE_KINDS = Object.freeze(['edit', 'comment', 'status', 'delete']);

/**
 * Light runtime validator — used by the dispatcher before persisting an
 * event so a malformed CRDT step doesn't poison the table.
 * @param {unknown} v
 * @returns {v is WriteBackChange}
 */
function isWriteBackChange(v) {
  if (!v || typeof v !== 'object') return false;
  const o = /** @type {Record<string, unknown>} */ (v);
  return (
    typeof o.documentId === 'string' && o.documentId.length > 0 &&
    typeof o.sourceId === 'string' && o.sourceId.length > 0 &&
    typeof o.sourcePath === 'string' &&
    typeof o.changeKind === 'string' &&
    VALID_CHANGE_KINDS.includes(/** @type {string} */ (o.changeKind)) &&
    'payload' in o &&
    (o.baseRevision === null || typeof o.baseRevision === 'string') &&
    typeof o.at === 'string'
  );
}

module.exports = {
  VALID_CHANGE_KINDS,
  isWriteBackChange,
};
