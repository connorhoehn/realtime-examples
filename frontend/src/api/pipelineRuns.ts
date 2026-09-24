// frontend/src/api/pipelineRuns.ts
//
// API client for pipeline run history — replaces localStorage-only persistence
// with DynamoDB-backed queries via platform-api bridge.

import type { PipelineRun } from '../types/pipeline';
import type { PipelineRunDetailResponse } from '../types/pipeline-contracts';
import {
  checkResponseForRateLimit,
  throwIfRateLimited,
} from './rateLimitGate';
import { platformAuthHeaders } from './platformAuth';

export interface ListRunsResponse {
  runs: PipelineRun[];
  nextCursor?: string;
}

/** completedAt - startedAt, or undefined when the run has not finished. */
function deriveDurationMs(r: Record<string, unknown>): number | undefined {
  if (typeof r.startedAt !== 'string' || typeof r.completedAt !== 'string') return undefined;
  const ms = new Date(r.completedAt).getTime() - new Date(r.startedAt).getTime();
  return Number.isFinite(ms) && ms >= 0 ? ms : undefined;
}

/**
 * Fetch pipeline run history from the backend API.
 * Falls back gracefully when the endpoint is unavailable.
 */
export async function listPipelineRuns(
  pipelineId: string,
  options?: { limit?: number; cursor?: string },
): Promise<ListRunsResponse> {
  const params = new URLSearchParams();
  if (options?.limit) params.set('limit', String(options.limit));
  if (options?.cursor) params.set('cursor', options.cursor);

  const url = `/api/pipelines/${pipelineId}/runs${params.toString() ? `?${params}` : ''}`;

  try {
    // Back off instead of cascading: once any pipeline fetch has seen a 429,
    // skip the network entirely for the cool-down window (the caller's
    // localStorage fallback kicks in via the empty result below).
    throwIfRateLimited();
    const res = await fetch(url, {
      headers: platformAuthHeaders({ 'Content-Type': 'application/json' }),
      credentials: 'include', // Send cookies for auth
    });

    checkResponseForRateLimit(res);
    if (!res.ok) {
      throw new Error(`Failed to list runs: ${res.status} ${res.statusText}`);
    }

    const data = await res.json();
    // Backend returns `runId`; frontend type uses `id`. Map here at the boundary.
    if (Array.isArray(data.runs)) {
      data.runs = data.runs
        .map((r: Record<string, unknown>) => ({
          ...r,
          id: r.id ?? r.runId,
          // The list route omits the run-level `durationMs` that the WS
          // `pipeline.run.completed` event carries, so an API-loaded run used
          // to render its duration as "--". Derive it from the timestamps the
          // route DOES return, at the same boundary that maps runId -> id.
          durationMs: r.durationMs ?? deriveDurationMs(r),
        }))
        .sort((a: Record<string, unknown>, b: Record<string, unknown>) => {
          const aT = a.startedAt ? new Date(a.startedAt as string).getTime() : 0;
          const bT = b.startedAt ? new Date(b.startedAt as string).getTime() : 0;
          return bT - aT;
        });
    }
    return data;
  } catch (err) {
    console.error('[pipelineRuns] Failed to fetch from API:', err);
    // Return empty result on API failure — caller can fallback to localStorage
    return { runs: [] };
  }
}

// ---------------------------------------------------------------------------
// Image lineage
// ---------------------------------------------------------------------------

export interface ImageLineageEntry {
  imageId: string;
  producedByStepId: string;
  producedByNodeKind: string;
  parentImageId?: string;
  width: number;
  height: number;
  mimeType: string;
  bbox?: { x: number; y: number; width: number; height: number };
  at: string;
}

/**
 * Fetch the image artifact DAG for a single run.
 * Returns [] on error or when the run has no image-producing steps.
 */
export async function getRunImageLineage(
  pipelineId: string,
  runId: string,
): Promise<ImageLineageEntry[]> {
  const url = `/api/pipeline/runs/${encodeURIComponent(runId)}/image-lineage?pipelineId=${encodeURIComponent(pipelineId)}`;
  try {
    const res = await fetch(url, {
      headers: platformAuthHeaders({ 'Content-Type': 'application/json' }),
      credentials: 'include',
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { entries: ImageLineageEntry[] };
    return Array.isArray(data.entries) ? data.entries : [];
  } catch {
    return [];
  }
}

/**
 * Fetch a single pipeline run by runId from the dedicated v2 endpoint.
 * The v2 handler does live-then-stored fallback so historical runs (no
 * longer in the runtime's in-memory state) resolve correctly. Returns
 * null on 404 or transport failure.
 *
 * Wire shape comes from `PipelineRunDetailResponse` in
 * frontend/src/types/pipeline-contracts.ts — kept in lockstep with
 * platform-api/src/pipeline/http/contracts.ts.
 */
export async function getPipelineRun(
  pipelineId: string,
  runId: string,
): Promise<PipelineRun | null> {
  const url = `/api/v2/pipelines/${encodeURIComponent(pipelineId)}/runs/${encodeURIComponent(runId)}`;

  try {
    const res = await fetch(url, {
      headers: platformAuthHeaders({ 'Content-Type': 'application/json' }),
      credentials: 'include',
    });
    if (res.status === 404) return null;
    if (!res.ok) {
      throw new Error(`Failed to get run: ${res.status} ${res.statusText}`);
    }
    const data = (await res.json()) as PipelineRunDetailResponse;
    // Backend uses `runId`; frontend's PipelineRun type uses `id`.
    // Normalize at the boundary so callers see one shape.
    //
    // `durationMs` is derived here for the same reason the LIST path derives
    // it above: the v2 run-detail response carries `startedAt`/`completedAt`
    // and no duration at all. Without this the run-detail header rendered its
    // duration as "—" for every finished run, and the run-comparison view
    // reported "Δ DURATION 0ms" no matter how far apart the two runs were —
    // both reading as "we measured this and it was nothing" rather than "the
    // field never arrived". Both confirmed in the browser.
    const row = data as unknown as Record<string, unknown>;
    return {
      ...row,
      id: data.runId,
      durationMs: typeof row.durationMs === 'number' ? row.durationMs : deriveDurationMs(row),
    } as PipelineRun;
  } catch (err) {
    console.error('[pipelineRuns] Failed to fetch run:', err);
    return null;
  }
}
