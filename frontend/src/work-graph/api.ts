import type {
  CollaborationRequest,
  ViewerWorkEdge,
  ViewerWorkNode,
  WorkGraphCapability,
  WorkGraphActionResponse,
  WorkGraphActivityRequest,
  WorkGraphSnapshot,
  WorkGraphSnapshotV2,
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

/** One transcript line the platform quoted back as the ground for an answer. */
export interface TranscriptAskCitation {
  segmentId: string;
  at: string;
  speaker: string;
  text: string;
}

export interface TranscriptAskResult {
  /** Null when the transcript simply does not answer the question. */
  answer: string | null;
  grounding: string;
  citations: TranscriptAskCitation[];
}

function parseAskResult(value: unknown): TranscriptAskResult | null {
  if (!isRecord(value)) return null;
  if (value.answer !== null && typeof value.answer !== 'string') return null;
  if (typeof value.grounding !== 'string') return null;
  const citations = Array.isArray(value.citations)
    ? value.citations.filter((item): item is TranscriptAskCitation => isRecord(item)
      && typeof item.segmentId === 'string'
      && typeof item.at === 'string'
      && typeof item.speaker === 'string'
      && typeof item.text === 'string')
    : [];
  return { answer: value.answer as string | null, grounding: value.grounding, citations };
}

/** One page of the held-back nodes (NFR #221). */
export interface WorkGraphOmittedPage {
  total: number;
  nodes: ViewerWorkNode[];
  next?: string;
}

export interface WorkGraphPeopleSummary {
  personId: string;
  sharing: 'active' | 'historical';
  fresh: boolean;
  updatedAt: string;
}

export type ComputeSessionCapability = Extract<
  WorkGraphCapability,
  'observe-terminal' | 'control-terminal'
>;

export type ComputeSessionStatus =
  | 'available'
  | 'running'
  | 'waiting'
  | 'stopped'
  | 'failed'
  | 'cancelled';

export interface ComputeSessionRef {
  personId: string;
  requestKey: string;
  sessionId: string;
}

export interface ComputeCapabilitySession {
  sessionId: string;
  capability: ComputeSessionCapability;
  expiresAt: string;
  active: true;
}

export interface ComputeSessionUseResult {
  capability: ComputeSessionCapability;
  result: { status?: ComputeSessionStatus; cancelled?: boolean };
}

export type SharingGrantMutationResult = {
  current: WorkSharingGrant;
  history?: WorkSharingGrant;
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

/** One handle's answer from `fetchPreviews`. */
export type PreviewBatchAnswer =
  | { handle: string; status: 'ready'; blob: Blob }
  | { handle: string; status: 'absent' | 'failed' };

const PREVIEW_TYPES = new Set(['image/svg+xml', 'image/png', 'image/jpeg', 'image/webp']);

/**
 * Reads a batch answer strictly: a handle the server did not answer, or
 * answered with anything but a known image type and base64 bytes, is
 * `failed` — never another handle's image and never a guessed type.
 */
export function parsePreviewBatch(value: unknown, handles: readonly string[]): PreviewBatchAnswer[] {
  const entries = (value && typeof value === 'object' && Array.isArray((value as { previews?: unknown }).previews)
    ? (value as { previews: unknown[] }).previews
    : []) as Array<Record<string, unknown>>;
  const byHandle = new Map<string, Record<string, unknown>>();
  for (const entry of entries) {
    if (entry && typeof entry.handle === 'string' && !byHandle.has(entry.handle)) byHandle.set(entry.handle, entry);
  }
  return handles.map((handle): PreviewBatchAnswer => {
    const entry = byHandle.get(handle);
    if (!entry) return { handle, status: 'failed' };
    if (entry.status === 'unavailable') return { handle, status: 'absent' };
    if (entry.status !== 'ok' || typeof entry.body !== 'string' || !PREVIEW_TYPES.has(String(entry.contentType))) {
      return { handle, status: 'failed' };
    }
    try {
      const binary = atob(entry.body);
      const bytes = new Uint8Array(binary.length);
      for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
      return { handle, status: 'ready', blob: new Blob([bytes], { type: String(entry.contentType) }) };
    } catch {
      return { handle, status: 'failed' };
    }
  });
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

function peopleSummaries(value: unknown): WorkGraphPeopleSummary[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is WorkGraphPeopleSummary => {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) return false;
    const summary = item as Partial<WorkGraphPeopleSummary>;
    return typeof summary.personId === 'string'
      && (summary.sharing === 'active' || summary.sharing === 'historical')
      && typeof summary.fresh === 'boolean'
      && typeof summary.updatedAt === 'string';
  });
}

const computeStatuses = new Set<ComputeSessionStatus>([
  'available', 'running', 'waiting', 'stopped', 'failed', 'cancelled',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function computeCapability(value: unknown): ComputeSessionCapability | null {
  return value === 'observe-terminal' || value === 'control-terminal' ? value : null;
}

function parseComputeSession(value: unknown): ComputeCapabilitySession | null {
  if (!isRecord(value)) return null;
  const capability = computeCapability(value.capability);
  return typeof value.sessionId === 'string'
    && value.sessionId.length > 0
    && capability
    && typeof value.expiresAt === 'string'
    && Number.isFinite(Date.parse(value.expiresAt))
    && value.active === true
    ? { sessionId: value.sessionId, capability, expiresAt: value.expiresAt, active: true }
    : null;
}

function parseComputeUseResult(
  value: unknown,
  requestedCapability: ComputeSessionCapability,
): ComputeSessionUseResult | null {
  if (!isRecord(value) || value.capability !== requestedCapability || !isRecord(value.result)) return null;
  const result: ComputeSessionUseResult['result'] = {};
  if (value.result.status !== undefined) {
    if (typeof value.result.status !== 'string' || !computeStatuses.has(value.result.status as ComputeSessionStatus)) return null;
    result.status = value.result.status as ComputeSessionStatus;
  }
  if (value.result.cancelled !== undefined) {
    if (typeof value.result.cancelled !== 'boolean') return null;
    result.cancelled = value.result.cancelled;
  }
  return { capability: requestedCapability, result };
}

function computeSessionPath(session: ComputeSessionRef): string {
  return '/api/work-graph/compute-sessions/'
    + `${encodeURIComponent(session.personId)}/${encodeURIComponent(session.requestKey)}/${encodeURIComponent(session.sessionId)}`;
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
    if (response.status === 204) return undefined as T;
    return response.json() as Promise<T>;
  }

  return {
    listPeople: async (signal?: AbortSignal) => peopleSummaries(
      await request<unknown>('/api/work-graph/people', { signal }),
    ),
    /**
     * `activity` is the opt-in v2 request: the server then returns a
     * schemaVersion 2 snapshot carrying the effort/detail layer beside the
     * same authorized nodes and edges. Omit it and the request and response
     * are byte-for-byte the v1 ones.
     */
    getGraph: (
      scope: { personId: string; day: string; timezone: string },
      signal?: AbortSignal,
      cursor?: string,
      activity?: WorkGraphActivityRequest,
    ) => {
      const query = new URLSearchParams({ day: scope.day, timezone: scope.timezone });
      if (cursor) query.set('cursor', cursor);
      if (activity) {
        query.set('schemaVersion', String(activity.schemaVersion));
        query.set('windowStart', activity.windowStart);
        query.set('windowEnd', activity.windowEnd);
        query.set('mode', activity.mode);
        // NFR #85: the platform names the snapshot's view so the stream's
        // first frame can be a patch against it (realtime-modules >= 0.86).
        if (activity.viewBase === 1) query.set('viewBase', '1');
      }
      return request<WorkGraphSnapshot | WorkGraphSnapshotV2>(
        `/api/work-graph/people/${encodeURIComponent(scope.personId)}/graph?${query.toString()}`,
        { signal },
      );
    },
    /**
     * NFR #221: one page of the nodes the snapshot held back under its cap
     * (`temporal.coverage.omitted`), newest first. `after` is the previous
     * page's `next`.
     */
    getOmitted: (
      scope: { personId: string; day: string; timezone: string },
      after: string | undefined,
      limit: number,
      signal?: AbortSignal,
    ) => {
      const query = new URLSearchParams({ day: scope.day, timezone: scope.timezone, limit: String(limit) });
      if (after) query.set('after', after);
      return request<WorkGraphOmittedPage>(
        `/api/work-graph/people/${encodeURIComponent(scope.personId)}/graph/omitted?${query.toString()}`,
        { signal },
      );
    },
    /**
     * Ask a question of one authorized transcript. The answer is whatever the
     * platform can ground in the transcript the viewer may read; a null answer
     * means it found none, which is a real result and not an error.
     */
    askTranscript: async (
      nodeId: string,
      body: { personId: string; day: string; timezone: string; question: string },
    ) => {
      const value = await request<unknown>(
        `/api/work-graph/transcripts/${encodeURIComponent(nodeId)}/ask`,
        { method: 'POST', body: JSON.stringify(body) },
      );
      const parsed = parseAskResult(value);
      if (!parsed) throw new WorkGraphApiError('invalid-response', 200);
      return parsed;
    },
    /**
     * One authorized revision preview, as bytes.
     *
     * The handle is opaque and comes from the snapshot; it is never built by
     * the client. The response is viewer-scoped (`private`, immutable, with a
     * content-hash ETag, so only this browser keeps it), is read through the
     * same bearer as everything else, and is never turned into a bare URL.
     */
    fetchPreview: async (
      handle: string,
      scope: { personId: string; day: string; timezone: string },
      signal?: AbortSignal,
    ): Promise<Blob> => {
      const token = await getAccessToken();
      if (!token) throw new WorkGraphApiError('unauthenticated', null);
      const query = new URLSearchParams(scope);
      const response = await fetchImpl(
        endpoint(baseUrl, `/api/work-graph/previews/${encodeURIComponent(handle)}?${query.toString()}`),
        { headers: { Authorization: `Bearer ${token}` }, signal },
      );
      if (!response.ok) throw new WorkGraphApiError(apiFailure(response.status), response.status);
      return response.blob();
    },
    /**
     * Several previews under one authorization pass on the server — what a
     * pane asks for when it opens. Each handle gets its own answer: bytes, or
     * `absent` (the server has nothing this viewer may see), or `failed`
     * (refused or unavailable right now, worth a retry). A whole-request
     * failure throws, exactly like `fetchPreview`.
     */
    fetchPreviews: async (
      handles: readonly string[],
      scope: { personId: string; day: string; timezone: string },
      signal?: AbortSignal,
    ): Promise<PreviewBatchAnswer[]> => {
      const value = await request<unknown>('/api/work-graph/previews/batch', {
        method: 'POST', body: JSON.stringify({ ...scope, handles }), signal,
      });
      return parsePreviewBatch(value, handles);
    },
    getNode: (scope: { personId: string; day: string; timezone: string }, id: string, signal?: AbortSignal) => {
      const query = new URLSearchParams(scope);
      return request<ViewerWorkNode>(`/api/work-graph/nodes/${encodeURIComponent(id)}?${query.toString()}`, { signal });
    },
    getEdge: (scope: { personId: string; day: string; timezone: string }, id: string, signal?: AbortSignal) => {
      const query = new URLSearchParams(scope);
      return request<ViewerWorkEdge>(`/api/work-graph/edges/${encodeURIComponent(id)}?${query.toString()}`, { signal });
    },
    exchangeAction: async (body: { target: WorkReferenceTarget; capability: WorkGraphCapability }) => {
      const value = await request<unknown>('/api/work-graph/actions', {
        method: 'POST', body: JSON.stringify(body),
      });
      const action = parseWorkGraphActionResponse(value, body.capability);
      if (!action) throw new WorkGraphApiError('invalid-response', 200);
      return action as WorkGraphActionResponse;
    },
    /**
     * Stop a run the viewer may look at. The platform answers 200 from the
     * replica that holds the run, or 202 once it has forwarded the cancel to
     * the replica that does (NFR #120); either way the stream reports the
     * run as stopped. A retry with the same key is the same cancel.
     */
    cancelRun: (runId: string, idempotencyKey?: string) => request<unknown>(`/api/pipelines/${encodeURIComponent(runId)}/cancel`, {
      method: 'POST',
      body: JSON.stringify({}),
      ...(idempotencyKey ? { headers: { 'Idempotency-Key': idempotencyKey } } : {}),
    }),
    listSharingGrants: (signal?: AbortSignal) => request<WorkSharingGrant[]>(
      '/api/work-graph/sharing-grants',
      { signal },
    ),
    createSharingGrant: (body: CreateSharingGrantRequest) => request<SharingGrantMutationResult>('/api/work-graph/sharing-grants', {
      method: 'POST', body: JSON.stringify(body),
    }),
    updateSharingGrant: (id: string, body: UpdateSharingGrantRequest) => request<WorkSharingGrant>(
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
    getComputeSession: async (session: ComputeSessionRef, signal?: AbortSignal) => {
      const value = parseComputeSession(await request<unknown>(computeSessionPath(session), { signal }));
      if (!value || value.sessionId !== session.sessionId) throw new WorkGraphApiError('invalid-response', 200);
      return value;
    },
    useComputeSession: async (session: ComputeSessionRef, capability: ComputeSessionCapability) => {
      const value = parseComputeUseResult(await request<unknown>(`${computeSessionPath(session)}/use`, {
        method: 'POST', body: JSON.stringify({ capability }),
      }), capability);
      if (!value) throw new WorkGraphApiError('invalid-response', 200);
      return value;
    },
    closeComputeSession: (session: ComputeSessionRef) => request<void>(computeSessionPath(session), {
      method: 'DELETE',
    }),
  };
}

export type WorkGraphApiClient = ReturnType<typeof createWorkGraphApiClient>;
