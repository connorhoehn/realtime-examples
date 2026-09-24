// frontend/src/api/judgments.ts
//
// Gateway-side REST client for the platform-api judgment data plane
// (rawText spillover + aggregates rollups). Implements the
// `JudgmentApi` contract from `@connorhoehn/ui-components/pipelines` so
// the JudgmentApiProvider can be wired with a single instance at the
// top of the tree.
//
// Layering:
//   - Owns URL conventions, auth/cookie handling, response shape
//     normalization at the API boundary.
//   - Knows NOTHING about React, rendering, or component lifecycles.
//   - Throws on transport errors so the hook can surface them; returns
//     null for "expected absence" (404 on raw-text means "not
//     available" — not an error).
//
// Mirrors the shape of api/pipelineRuns.ts (cookie-credentialed fetch
// with manual error handling). When auth + URL conventions evolve, this
// is the only file the rest of the frontend cares about.

import type {
  FetchAggregatesParams,
  FetchAggregatesResult,
  JudgmentApi,
} from '@connorhoehn/ui-components/pipelines';
import { platformAuthHeaders } from './platformAuth';

/**
 * Fetches the full rawModelText for a judgment. Returns null on 404
 * (truncated body + no S3 store, missing row, or S3 fetch failed —
 * the route normalizes all 3 to 404). Throws on other transport errors
 * so the UI can surface them.
 */
export async function fetchJudgmentRawText(judgmentId: string): Promise<string | null> {
  const url = `/api/judgments/${encodeURIComponent(judgmentId)}/raw-text`;
  const res = await fetch(url, {
    headers: platformAuthHeaders({ 'Content-Type': 'application/json' }),
    credentials: 'include',
  });
  if (res.status === 404) return null;
  if (!res.ok) {
    throw new Error(`fetchJudgmentRawText failed: ${res.status} ${res.statusText}`);
  }
  const body = (await res.json()) as { judgmentId: string; rawModelText: string };
  return body.rawModelText;
}

/**
 * Lists per-day aggregate rollups for a pipeline OR rubric. Throws on
 * any non-2xx response so the hook's error state surfaces validation
 * errors (400 from missing partition key, etc.).
 */
export async function fetchJudgmentAggregates(
  params: FetchAggregatesParams,
): Promise<FetchAggregatesResult> {
  const qs = new URLSearchParams();
  if (params.pipelineId) qs.set('pipelineId', params.pipelineId);
  if (params.rubricId) qs.set('rubricId', params.rubricId);
  if (params.since) qs.set('since', params.since);
  if (params.until) qs.set('until', params.until);
  if (typeof params.limit === 'number') qs.set('limit', String(params.limit));

  const url = `/api/judgments/aggregates${qs.toString() ? `?${qs}` : ''}`;
  const res = await fetch(url, {
    headers: platformAuthHeaders({ 'Content-Type': 'application/json' }),
    credentials: 'include',
  });

  if (!res.ok) {
    let detail = '';
    try {
      const errBody = (await res.json()) as { error?: string };
      if (errBody?.error) detail = `: ${errBody.error}`;
    } catch {
      // Body wasn't JSON. Fall through to status text.
    }
    throw new Error(`fetchJudgmentAggregates failed (${res.status})${detail}`);
  }

  return (await res.json()) as FetchAggregatesResult;
}

/**
 * Singleton implementation of the `JudgmentApi` contract for this app.
 * Pass into `<JudgmentApiProvider value={judgmentApi}>` once at the
 * top of the tree.
 */
export const judgmentApi: JudgmentApi = {
  fetchRawText: fetchJudgmentRawText,
  fetchAggregates: fetchJudgmentAggregates,
};
