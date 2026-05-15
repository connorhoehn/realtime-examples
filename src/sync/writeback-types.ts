// src/sync/writeback-types.ts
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

export type WriteBackChangeKind = 'edit' | 'comment' | 'status' | 'delete';

/**
 * Dispatcher-level write-back event — the row persisted to the
 * `pipeline-writeback-events` DDB table and the unit handed to a
 * WriteBackDriver by the registry.
 */
export interface WriteBackChange {
  /** Canonical platform doc id (CRDT channel id). */
  documentId: string;
  /** IngestSource that originated the doc (FK to ingest-sources). */
  sourceId: string;
  /** Path within the source (FK with sourceId into ingest-sync-state). */
  sourcePath: string;
  changeKind: WriteBackChangeKind;
  /**
   * Opaque change body — JSON Patch, CRDT step, status delta.
   * Drivers decide how to translate this to their own shape.
   */
  payload: unknown;
  /**
   * Source-side revision the change was authored against,
   * or null when unknown. Used for conflict detection.
   */
  baseRevision: string | null;
  /** ISO8601 timestamp of when the platform observed the change. */
  at: string;
}

export type WriteBackEventStatus =
  | 'pending'
  | 'in_flight'
  | 'acked'
  | 'conflict'
  | 'failed'
  | 'discarded';

/**
 * Persistence-layer wrapping of a WriteBackChange. Adds the eventId,
 * dispatcher status fields, and retry counters.
 */
export interface WriteBackEventRow {
  /** Generated UUID — DDB hash key. */
  eventId: string;
  /** Indexed for list-by-document. */
  documentId: string;
  sourceId: string;
  sourcePath: string;
  changeKind: WriteBackChangeKind;
  payload: unknown;
  baseRevision: string | null;
  /** Original observation timestamp (ISO). */
  at: string;
  /** Dispatcher state machine. */
  status: WriteBackEventStatus;
  /** ISO — used as the GSI sort key. */
  statusUpdatedAt: string;
  /** How many times a driver was called for this row. */
  attempts: number;
  /** Last driver error message (truncated). */
  lastError: string | null;
  /** The source.type the dispatcher routed to (for audit). */
  driverKind: string | null;
  /** Optional epoch-second TTL for old rows. */
  ttl?: number;
}

export type WriteBackConflictStatus = 'open' | 'resolved' | 'discarded';

/**
 * Conflict row persisted to `pipeline-writeback-conflicts` for operator UI.
 */
export interface WriteBackConflictRow {
  /** UUID — DDB hash key. */
  conflictId: string;
  /** FK to the originating WriteBackEventRow. */
  eventId: string;
  /** Indexed for the per-document Conflicts page. */
  documentId: string;
  sourceId: string;
  sourcePath: string;
  /** Revision dispatcher attempted to write against. */
  expectedRevision: string | null;
  /** Revision the source actually has now. */
  remoteRevision: string;
  /** The platform's pending change. */
  localPayload: unknown;
  /** Driver-supplied snapshot of remote (when fetchable). */
  remotePayload?: unknown;
  /** ISO timestamp of conflict detection. */
  detectedAt: string;
  status: WriteBackConflictStatus;
  /** Operator user id, set on resolution. */
  resolvedBy: string | null;
  resolvedAt: string | null;
  resolution: 'keep-local' | 'keep-remote' | 'manual-merge' | null;
  ttl?: number;
}

export interface WriteBackDriverPushResult {
  status: 'ack' | 'conflict' | 'error';
  /** Set when status==='ack'. */
  newRevision?: string;
  /** Set when status==='conflict'. */
  expectedRevision?: string;
  /** Set when status==='conflict'. */
  remoteRevision?: string;
  /** Set when status==='conflict'. */
  remotePayload?: unknown;
  /** Set when status==='error'. */
  code?: string;
  /** Set when status==='error'. */
  message?: string;
  /** Set when status==='error'. */
  retriable?: boolean;
}

/**
 * Driver contract from the dispatcher's perspective. Each connector
 * (Drive, Confluence, Jira, …) registers a driver implementation under
 * a kind matching `IngestSource.type`. Drivers translate the
 * dispatcher's WriteBackChange into a source-specific API call.
 */
export interface WriteBackDriver {
  /** Matches IngestSource.type. */
  kind: string;
  push(change: WriteBackChange): Promise<WriteBackDriverPushResult>;
}

/**
 * The interface other agents implement to hand drivers to the
 * dispatcher. The dispatcher does NOT instantiate connectors — it
 * looks them up by kind via the registry.
 */
export interface WriteBackDriverRegistry {
  /** Register (or replace) the driver for a given kind. */
  register(driver: WriteBackDriver): void;
  /**
   * Lookup a driver by source kind. Returns null when none registered;
   * the dispatcher falls back to the default stub in that case.
   */
  get(kind: string): WriteBackDriver | null;
  /** Enumerate registered kinds. Used by health endpoints. */
  list(): string[];
}

export const VALID_CHANGE_KINDS: ReadonlyArray<string> = Object.freeze([
  'edit',
  'comment',
  'status',
  'delete',
]);

/**
 * Light runtime validator — used by the dispatcher before persisting an
 * event so a malformed CRDT step doesn't poison the table.
 */
export function isWriteBackChange(v: unknown): v is WriteBackChange {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  return (
    typeof o.documentId === 'string' && o.documentId.length > 0 &&
    typeof o.sourceId === 'string' && o.sourceId.length > 0 &&
    typeof o.sourcePath === 'string' &&
    typeof o.changeKind === 'string' &&
    VALID_CHANGE_KINDS.includes(o.changeKind as string) &&
    'payload' in o &&
    (o.baseRevision === null || typeof o.baseRevision === 'string') &&
    typeof o.at === 'string'
  );
}
