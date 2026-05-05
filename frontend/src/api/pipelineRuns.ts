// frontend/src/api/pipelineRuns.ts
//
// API client for fetching pipeline run history from DynamoDB via social-api.
//
// Task #1002 — pipeline run history integration.

import type { PipelineRun } from '../types/pipeline';

export interface ListRunsResponse {
  runs: PipelineRun[];
  nextCursor?: string;
}

/**
 * Fetch historical runs for a pipeline from DynamoDB.
 *
 * @param pipelineId - Pipeline ID
 * @param options - Query options (limit, pagination cursor)
 * @returns Promise<ListRunsResponse>
 * @throws Error if fetch fails
 */
export async function listPipelineRuns(
  pipelineId: string,
  options?: { limit?: number; cursor?: string },
): Promise<ListRunsResponse> {
  const params = new URLSearchParams();
  if (options?.limit) params.set('limit', String(options.limit));
  if (options?.cursor) params.set('cursor', options.cursor);

  const url = `/api/pipelines/${pipelineId}/runs${params.toString() ? `?${params}` : ''}`;
  const res = await fetch(url);

  if (!res.ok) {
    throw new Error(`Failed to list runs: ${res.status}`);
  }

  return res.json();
}
