// frontend/src/api/pipelineRuns.ts
//
// API client for pipeline run history — replaces localStorage-only persistence
// with DynamoDB-backed queries via social-api bridge.

import type { PipelineRun } from '../types/pipeline';

export interface ListRunsResponse {
  runs: PipelineRun[];
  nextCursor?: string;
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
    const res = await fetch(url, {
      headers: {
        'Content-Type': 'application/json',
      },
      credentials: 'include', // Send cookies for auth
    });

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

/**
 * Fetch a single pipeline run by runId. Uses the list endpoint with limit=1
 * and filters client-side since no dedicated single-run endpoint exists yet.
 * Returns null when the run cannot be found or the endpoint is unavailable.
 */
export async function getPipelineRun(
  pipelineId: string,
  runId: string,
): Promise<PipelineRun | null> {
  const url = `/api/pipelines/${encodeURIComponent(pipelineId)}/runs?limit=10`;

  try {
    const res = await fetch(url, {
      headers: {
        'Content-Type': 'application/json',
      },
      credentials: 'include',
    });

    if (!res.ok) {
      throw new Error(`Failed to get run: ${res.status} ${res.statusText}`);
    }

    const data = await res.json();
    if (!Array.isArray(data.runs)) return null;

    // Backend returns `runId`; frontend uses `id`. Normalize at the boundary.
    const runs: PipelineRun[] = data.runs.map((r: Record<string, unknown>) => ({
      ...r,
      id: r.id ?? r.runId,
    }));

    return runs.find((r) => r.id === runId) ?? null;
  } catch (err) {
    console.error('[pipelineRuns] Failed to fetch run:', err);
    return null;
  }
}
