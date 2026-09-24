// frontend/src/api/pipelineDLQ.ts
//
// API client for the pipeline Dead Letter Queue inspector endpoints.
// Backend: GET /api/pipelines/dlq, POST /api/pipelines/dlq/redrive,
// POST /api/pipelines/dlq/purge (platform-api/src/routes/pipelineDLQ.ts).
//
// The list endpoint returns distributed-core DLQ entries: the failed
// message is nested under `envelope` (`envelope.id`, `envelope.body.type`,
// `envelope.body.payload`) and the failure metadata sits beside it
// (`lastError`, `failedAtMs`, `totalAttempts`, `errorKind`). The inspector
// used to read a flat `messageId`/`eventType`/`failedAt` shape that the
// server never sent, so every row rendered an empty type, "NaNd ago", and
// Redrive POSTed `ids: [null]`. `toDlqEntry` is the ONE place the wire
// shape becomes the view model; everything downstream reads `DLQEntry`.

import { PLATFORM_API_URL } from '../utils/platformApi';
import { platformAuthHeaders } from './platformAuth';

// ---------------------------------------------------------------------------
// Wire shape (what the server sends)
// ---------------------------------------------------------------------------

export interface RawDLQEnvelope {
  id: string;
  body: {
    id?: string;
    type: string;
    payload: unknown;
    timestamp?: number | string;
    sourceNodeId?: string;
  };
  enqueuedAtMs?: number;
  attemptCount?: number;
}

export interface RawDLQEntry {
  envelope: RawDLQEnvelope;
  lastError?: string;
  failedAtMs?: number;
  totalAttempts?: number;
  errorKind?: string | null;
}

// ---------------------------------------------------------------------------
// View model (what the inspector renders)
// ---------------------------------------------------------------------------

export interface DLQEntry {
  /** `envelope.id` — the id redrive/purge take. */
  id: string;
  /** `envelope.body.type`, e.g. `pipeline:run:retrigger`. */
  eventType: string;
  /** `envelope.body.payload`, untouched. */
  payload: unknown;
  lastError: string;
  /** ISO timestamp derived from `failedAtMs` (falls back to `enqueuedAtMs`). */
  failedAt: string;
  /** `totalAttempts`, falling back to `envelope.attemptCount`. */
  attempts: number;
  errorKind: string | null;
}

/** Event type a failed pipeline run is filed under. */
export const RUN_RETRIGGER_EVENT = 'pipeline:run:retrigger';

/** Payload of a `pipeline:run:retrigger` entry (platform-api failedRunDeadLetters.ts). */
export interface RunRetriggerPayload {
  pipelineId: string;
  failedRunId: string;
  triggerPayload?: Record<string, unknown>;
  triggeredBy?: unknown;
  error?: { nodeId?: string; message?: string };
}

/**
 * The typed payload of a failed-run entry, or null for any other event type
 * (or a malformed payload). Lets the inspector show the failing step and the
 * run link only where they exist.
 */
export function runRetriggerPayload(entry: DLQEntry): RunRetriggerPayload | null {
  if (entry.eventType !== RUN_RETRIGGER_EVENT) return null;
  const p = entry.payload;
  if (typeof p !== 'object' || p === null) return null;
  const r = p as Partial<RunRetriggerPayload>;
  if (typeof r.pipelineId !== 'string' || typeof r.failedRunId !== 'string') return null;
  return r as RunRetriggerPayload;
}

function toIso(ms: unknown, fallbackMs: unknown): string {
  const n = typeof ms === 'number' && Number.isFinite(ms)
    ? ms
    : typeof fallbackMs === 'number' && Number.isFinite(fallbackMs)
      ? fallbackMs
      : Date.now();
  return new Date(n).toISOString();
}

/** Map one server entry into the inspector's view model. */
export function toDlqEntry(raw: RawDLQEntry): DLQEntry {
  const env = raw.envelope ?? ({} as RawDLQEnvelope);
  const body = env.body ?? ({} as RawDLQEnvelope['body']);
  return {
    id: env.id,
    eventType: typeof body.type === 'string' ? body.type : '',
    payload: body.payload,
    lastError: typeof raw.lastError === 'string' ? raw.lastError : '',
    failedAt: toIso(raw.failedAtMs, env.enqueuedAtMs),
    attempts: raw.totalAttempts ?? env.attemptCount ?? 0,
    errorKind: raw.errorKind ?? null,
  };
}

// ---------------------------------------------------------------------------
// Responses
// ---------------------------------------------------------------------------

export interface DLQListResponse {
  items: DLQEntry[];
  nextCursor?: string;
}

/** distributed-core `RedriveResult`: a count plus per-id failures. */
export interface DLQRedriveResponse {
  redriven: number;
  failed: Array<{ id: string; reason: string }>;
}

/** distributed-core `PurgeResult`: a count. */
export interface DLQPurgeResponse {
  purged: number;
}

// ---------------------------------------------------------------------------
// Calls
// ---------------------------------------------------------------------------

/**
 * Fetch DLQ entries with optional filters, mapped to `DLQEntry`.
 */
export async function listDLQEntries(options?: {
  limit?: number;
  cursor?: string;
  errorKind?: string;
  sinceMs?: number;
}): Promise<DLQListResponse> {
  const params = new URLSearchParams();
  if (options?.limit) params.set('limit', String(options.limit));
  if (options?.cursor) params.set('cursor', options.cursor);
  if (options?.errorKind) params.set('errorKind', options.errorKind);
  if (options?.sinceMs) params.set('sinceMs', String(options.sinceMs));

  const url = `${PLATFORM_API_URL}/api/pipelines/dlq${params.toString() ? `?${params}` : ''}`;

  const res = await fetch(url, {
    headers: platformAuthHeaders({ 'Content-Type': 'application/json' }),
    credentials: 'include',
  });

  if (res.status === 503) {
    return { items: [] };
  }

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Failed to fetch DLQ: ${res.status} ${text}`);
  }

  const body = (await res.json()) as { items?: RawDLQEntry[]; nextCursor?: string; cursor?: string };
  const items = Array.isArray(body.items) ? body.items.map(toDlqEntry) : [];
  const nextCursor = body.nextCursor ?? body.cursor;
  return nextCursor ? { items, nextCursor } : { items };
}

/**
 * Redrive one or more DLQ entries (re-publish them to the event bus).
 */
export async function redriveDLQEntries(
  ids: string[],
  options?: { resetAttempts?: boolean; preview?: boolean },
): Promise<DLQRedriveResponse> {
  const res = await fetch(`${PLATFORM_API_URL}/api/pipelines/dlq/redrive`, {
    method: 'POST',
    headers: platformAuthHeaders({ 'Content-Type': 'application/json' }),
    credentials: 'include',
    body: JSON.stringify({
      ids,
      ...(options?.resetAttempts ? { resetAttempts: true } : {}),
      ...(options?.preview ? { preview: true } : {}),
    }),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Redrive failed: ${res.status} ${text}`);
  }

  const body = (await res.json()) as Partial<DLQRedriveResponse>;
  return {
    redriven: typeof body.redriven === 'number' ? body.redriven : 0,
    failed: Array.isArray(body.failed) ? body.failed : [],
  };
}

/**
 * Purge (permanently delete) one or more DLQ entries.
 */
export async function purgeDLQEntries(
  ids: string[],
  options?: { preview?: boolean },
): Promise<DLQPurgeResponse> {
  const res = await fetch(`${PLATFORM_API_URL}/api/pipelines/dlq/purge`, {
    method: 'POST',
    headers: platformAuthHeaders({ 'Content-Type': 'application/json' }),
    credentials: 'include',
    body: JSON.stringify({
      ids,
      ...(options?.preview ? { preview: true } : {}),
    }),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Purge failed: ${res.status} ${text}`);
  }

  const body = (await res.json()) as Partial<DLQPurgeResponse>;
  return { purged: typeof body.purged === 'number' ? body.purged : 0 };
}

// ---------------------------------------------------------------------------
// Redrive follow-up: which run did the redrive start?
// ---------------------------------------------------------------------------

/**
 * `GET /api/pipelines/:pipelineId/runs/:runId` → the run's `redrivenBy`
 * list (the ids of runs a redrive started from it), newest last. Empty when
 * the run was never redriven or cannot be read.
 */
export async function getRunRedrivenBy(pipelineId: string, runId: string): Promise<string[]> {
  const url = `${PLATFORM_API_URL}/api/pipelines/${encodeURIComponent(pipelineId)}/runs/${encodeURIComponent(runId)}`;
  const res = await fetch(url, {
    headers: platformAuthHeaders({ 'Content-Type': 'application/json' }),
    credentials: 'include',
  });
  if (!res.ok) return [];
  const body = (await res.json()) as { run?: { redrivenBy?: unknown }; redrivenBy?: unknown };
  const list = body.run?.redrivenBy ?? body.redrivenBy;
  return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];
}

/**
 * Poll the original run until `redrivenBy` grows past `priorCount` and
 * return the newest redriven run id, or null when it never shows up within
 * `attempts × intervalMs`. The redriven run starts asynchronously after the
 * redrive POST returns, so a single GET right after the click races it.
 */
export async function awaitRedrivenBy(
  pipelineId: string,
  runId: string,
  priorCount: number,
  opts: { attempts?: number; intervalMs?: number } = {},
): Promise<string | null> {
  const attempts = opts.attempts ?? 10;
  const intervalMs = opts.intervalMs ?? 2_000;
  for (let i = 0; i < attempts; i++) {
    const list = await getRunRedrivenBy(pipelineId, runId);
    if (list.length > priorCount) return list[list.length - 1];
    if (i < attempts - 1) await new Promise((r) => setTimeout(r, intervalMs));
  }
  return null;
}
