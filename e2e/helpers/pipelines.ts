// e2e/helpers/pipelines.ts
//
// Shared plumbing for the `pipelines-*` specs: a dev JWT for the SHARED
// `dev-grace` identity, a thin platform-api fetch, and a poll helper.
//
// Why a separate JWT minter when fixtures/identity.ts already has one: these
// specs drive the browser with a plain `?as=grace`, so the browser's subject
// is `dev-grace` (not the per-run isolated `dev-e2e-grace-<nonce>` the
// fixtures mint). API calls made from the spec have to be the SAME subject
// or participant-gated reads (recordings, runs triggered by that user)
// would disagree with what the page shows.
//
// Token shape: `{alg:'none',typ:'JWT'}` header, base64url payload, empty
// signature (trailing '.'). platform-api and the gateway decode without
// verifying under SKIP_AUTH — the local-dev trust model.

import { expect } from '@playwright/test';

export const PLATFORM_API =
  process.env.PLATFORM_API_URL ?? 'http://localhost:13001';

const DEV_NAMES: Record<string, { first: string; last: string }> = {
  alice: { first: 'Alice', last: 'Chen' },
  bob: { first: 'Bob', last: 'Martinez' },
  carol: { first: 'Carol', last: 'Johnson' },
  dave: { first: 'Dave', last: 'Williams' },
  eve: { first: 'Eve', last: 'Thompson' },
  frank: { first: 'Frank', last: 'Davis' },
  grace: { first: 'Grace', last: 'Wilson' },
  hank: { first: 'Hank', last: 'Anderson' },
};

function b64url(value: unknown): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

/** Unsigned dev JWT for the shared `dev-<name>` identity (`?as=<name>`). */
export function devJwt(name = 'grace'): string {
  const key = name.toLowerCase();
  const { first, last } = DEV_NAMES[key] ?? {
    first: key.charAt(0).toUpperCase() + key.slice(1),
    last: 'User',
  };
  const header = b64url({ alg: 'none', typ: 'JWT' });
  const payload = b64url({
    sub: `dev-${key}`,
    email: `${key}@example.com`,
    given_name: first,
    family_name: last,
    iat: Math.floor(Date.now() / 1000),
  });
  return `${header}.${payload}.`;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: string,
    readonly url: string,
  ) {
    super(`${status} ${url}: ${body.slice(0, 300)}`);
    this.name = 'ApiError';
  }
}

/**
 * platform-api fetch as `dev-<as>`. Throws ApiError on a non-2xx so a spec
 * can `.catch()` a 404 (e.g. "room missing → create it") without parsing.
 */
export async function api<T = unknown>(
  path: string,
  init: { method?: string; body?: unknown; as?: string } = {},
): Promise<T> {
  const url = `${PLATFORM_API}${path}`;
  const res = await fetch(url, {
    method: init.method ?? 'GET',
    headers: {
      Authorization: `Bearer ${devJwt(init.as ?? 'grace')}`,
      'Content-Type': 'application/json',
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const text = await res.text();
  if (!res.ok) throw new ApiError(res.status, text, url);
  return (text ? JSON.parse(text) : undefined) as T;
}

// ---------------------------------------------------------------------------
// Pipeline runs
// ---------------------------------------------------------------------------

export interface RunSummary {
  runId: string;
  pipelineId: string;
  status: string;
  startedAt?: string;
  completedAt?: string;
  redriveOf?: string;
  redrivenBy?: string[];
  error?: unknown;
  steps?: Record<string, { status?: string; output?: Record<string, unknown> }>;
}

/**
 * `GET /api/pipelines/:id/runs?limit=n`, sorted newest first HERE.
 *
 * The endpoint applies `limit` BEFORE any time ordering (observed: with 21
 * runs, `limit=5` returned runs from 22:29, 22:12, 21:37, 01:46, 01:50 and
 * omitted the one started 01:51), so a small page is not "the latest runs".
 * Default to the endpoint's maximum page (100) and sort
 * client-side; callers that want "the latest" take `[0]` of THIS result.
 */
export async function listRuns(pipelineId: string, limit = 100): Promise<RunSummary[]> {
  const res = await api<{ runs?: RunSummary[] } | RunSummary[]>(
    `/api/pipelines/${encodeURIComponent(pipelineId)}/runs?limit=${limit}`,
  );
  const runs = Array.isArray(res) ? res : (res.runs ?? []);
  return [...runs].sort(
    (a, b) => new Date(b.startedAt ?? 0).getTime() - new Date(a.startedAt ?? 0).getTime(),
  );
}

/** `GET /api/pipelines/:id/runs/:runId` — the full snapshot (carries redriveOf/redrivenBy). */
export async function getRun(pipelineId: string, runId: string): Promise<RunSummary> {
  const res = await api<{ run?: RunSummary } | RunSummary>(
    `/api/pipelines/${encodeURIComponent(pipelineId)}/runs/${encodeURIComponent(runId)}`,
  );
  return 'run' in res && res.run ? res.run : (res as RunSummary);
}

// ---------------------------------------------------------------------------
// DLQ
// ---------------------------------------------------------------------------

export interface DlqItem {
  envelope: {
    id: string;
    body: {
      type: string;
      payload: {
        pipelineId?: string;
        failedRunId?: string;
        triggerPayload?: Record<string, unknown>;
        error?: { nodeId?: string; message?: string };
      };
    };
  };
  lastError: string;
  failedAtMs: number;
  errorKind: string | null;
}

export async function listDlq(limit = 200): Promise<DlqItem[]> {
  const res = await api<{ items: DlqItem[] }>(`/api/pipelines/dlq?limit=${limit}`);
  return res.items ?? [];
}

export async function purgeDlq(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  await api('/api/pipelines/dlq/purge', { method: 'POST', body: { ids } });
}

// ---------------------------------------------------------------------------
// Polling
// ---------------------------------------------------------------------------

/**
 * Poll `read()` until `pred` accepts its value. Fails with the LAST observed
 * value in the message so a timeout tells you what the API was saying.
 */
export async function pollUntil<T>(
  label: string,
  read: () => Promise<T>,
  pred: (v: T) => boolean,
  opts: { timeoutMs: number; intervalMs?: number },
): Promise<T> {
  const deadline = Date.now() + opts.timeoutMs;
  let last: T | undefined;
  let lastErr: unknown;
  while (Date.now() < deadline) {
    try {
      last = await read();
      if (pred(last)) return last;
    } catch (err) {
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, opts.intervalMs ?? 1_000));
  }
  const seen = lastErr
    ? `last error: ${lastErr instanceof Error ? lastErr.message : String(lastErr)}`
    : `last value: ${JSON.stringify(last)?.slice(0, 600)}`;
  expect(false, `${label} did not happen within ${opts.timeoutMs}ms — ${seen}`).toBe(true);
  throw new Error('unreachable');
}
