import type {
  CollaborationRequest,
  ViewerWorkEdge,
  ViewerWorkNode,
  WorkGraphCapability,
  WorkGraphActionResponse,
  WorkGraphSnapshot,
  WorkReference,
  WorkReferenceResolution,
  WorkReferenceTarget,
} from './contracts';
import { parseWorkGraphActionResponse } from './drilldowns';

export type SharingAudience =
  | { kind: 'people'; personIds: string[] }
  | { kind: 'conversation'; conversationIds: string[] }
  | { kind: 'organization' };

export interface SharingSelection {
  nodeIds: string[];
  edgeIds: string[];
  disclosure: 'existence' | 'summary' | 'details';
}

export interface CreateSharingGrantRequest {
  audience: SharingAudience;
  selection: SharingSelection;
  expiresAt: string;
  history?: { dayFrom: string; dayThrough: string; expiresAt: string };
}

export interface UpdateSharingGrantRequest {
  expectedRevision: number;
  action?: 'pause' | 'resume' | 'stop';
  audience?: SharingAudience;
  selection?: SharingSelection;
  expiresAt?: string;
}

export interface CreateCollaborationRequest {
  target: WorkReferenceTarget;
  capability: WorkGraphCapability;
  expiresAt: string;
}

export interface WorkGraphPeopleSummary {
  personId: string;
  sharing: 'active' | 'historical';
  fresh: boolean;
  updatedAt: string;
}

export type SharingGrantMutationResult = WorkSharingGrant | {
  grant: WorkSharingGrant;
  historyGrant?: WorkSharingGrant;
};

export interface WorkSharingGrant {
  schemaVersion: 1;
  id: string;
  organizationId: string;
  ownerId: string;
  audience: SharingAudience;
  selection: SharingSelection;
  state: 'active' | 'paused' | 'stopped' | 'expired';
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
  revision: number;
  historyGrantId?: string;
  dayFrom?: string;
  dayThrough?: string;
}

export type WorkGraphApiFailure =
  | 'unauthenticated'
  | 'unavailable'
  | 'conflict'
  | 'source-unavailable'
  | 'invalid-request'
  | 'rate-limited'
  | 'invalid-response'
  | 'unexpected';

export class WorkGraphApiError extends Error {
  readonly failure: WorkGraphApiFailure;
  readonly status: number | null;

  constructor(
    failure: WorkGraphApiFailure,
    status: number | null,
  ) {
    super(failure === 'unavailable' ? 'This work item is unavailable.' : `Work graph request failed: ${failure}`);
    this.name = 'WorkGraphApiError';
    this.failure = failure;
    this.status = status;
  }
}

export interface WorkGraphApiClientOptions {
  baseUrl: string;
  getAccessToken(): string | null | Promise<string | null>;
  fetchImpl?: typeof fetch;
}

function apiFailure(status: number): WorkGraphApiFailure {
  if (status === 400 || status === 413) return 'invalid-request';
  if (status === 401) return 'unauthenticated';
  if (status === 404) return 'unavailable';
  if (status === 409) return 'conflict';
  if (status === 429) return 'rate-limited';
  if (status === 503) return 'source-unavailable';
  return 'unexpected';
}

function endpoint(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/$/, '')}${path}`;
}

export function createWorkGraphApiClient({
  baseUrl,
  getAccessToken,
  fetchImpl = fetch,
}: WorkGraphApiClientOptions) {
  async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const token = await getAccessToken();
    if (!token) throw new WorkGraphApiError('unauthenticated', null);

    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${token}`);
    if (init.body !== undefined) headers.set('Content-Type', 'application/json');
    const response = await fetchImpl(endpoint(baseUrl, path), { ...init, headers });
    if (!response.ok) throw new WorkGraphApiError(apiFailure(response.status), response.status);
    return response.json() as Promise<T>;
  }

  return {
    listPeople: (signal?: AbortSignal) => request<WorkGraphPeopleSummary[]>('/api/work-graph/people', { signal }),
    getGraph: (
      scope: { personId: string; day: string; timezone: string },
      signal?: AbortSignal,
      cursor?: string,
    ) => {
      const query = new URLSearchParams({ day: scope.day, timezone: scope.timezone });
      if (cursor) query.set('cursor', cursor);
      return request<WorkGraphSnapshot>(
        `/api/work-graph/people/${encodeURIComponent(scope.personId)}/graph?${query.toString()}`,
        { signal },
      );
    },
    getNode: (id: string, signal?: AbortSignal) =>
      request<ViewerWorkNode>(`/api/work-graph/nodes/${encodeURIComponent(id)}`, { signal }),
    getEdge: (id: string, signal?: AbortSignal) =>
      request<ViewerWorkEdge>(`/api/work-graph/edges/${encodeURIComponent(id)}`, { signal }),
    exchangeAction: async (body: { target: WorkReferenceTarget; capability: WorkGraphCapability }) => {
      const value = await request<unknown>('/api/work-graph/actions', {
        method: 'POST', body: JSON.stringify(body),
      });
      const action = parseWorkGraphActionResponse(value, body.capability);
      if (!action) throw new WorkGraphApiError('invalid-response', 200);
      return action as WorkGraphActionResponse;
    },
    listSharingGrants: (signal?: AbortSignal) => request<WorkSharingGrant[]>(
      '/api/work-graph/sharing-grants',
      { signal },
    ),
    createSharingGrant: (body: CreateSharingGrantRequest) => request<SharingGrantMutationResult>('/api/work-graph/sharing-grants', {
      method: 'POST', body: JSON.stringify(body),
    }),
    updateSharingGrant: (id: string, body: UpdateSharingGrantRequest) => request<SharingGrantMutationResult>(
      `/api/work-graph/sharing-grants/${encodeURIComponent(id)}`,
      { method: 'PATCH', body: JSON.stringify(body) },
    ),
    resolveReferences: (references: WorkReference[]) => request<WorkReferenceResolution[]>(
      '/api/work-graph/references/resolve',
      { method: 'POST', body: JSON.stringify({ references }) },
    ),
    createCollaborationRequest: (body: CreateCollaborationRequest) => request<CollaborationRequest>(
      '/api/work-graph/collaboration-requests',
      { method: 'POST', body: JSON.stringify(body) },
    ),
    listCollaborationRequests: (signal?: AbortSignal) => request<CollaborationRequest[]>(
      '/api/work-graph/collaboration-requests',
      { signal },
    ),
    updateCollaborationRequest: (
      id: string,
      body: { expectedRevision: number; action: 'accept' | 'decline' | 'revoke' },
    ) => request<CollaborationRequest>(`/api/work-graph/collaboration-requests/${encodeURIComponent(id)}`, {
      method: 'PATCH', body: JSON.stringify(body),
    }),
  };
}

export type WorkGraphApiClient = ReturnType<typeof createWorkGraphApiClient>;
