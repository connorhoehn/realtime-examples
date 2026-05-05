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

    return res.json();
  } catch (err) {
    console.error('[pipelineRuns] Failed to fetch from API:', err);
    // Return empty result on API failure — caller can fallback to localStorage
    return { runs: [] };
  }
}
