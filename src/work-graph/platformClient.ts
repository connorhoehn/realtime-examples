import { SERVICE_AUTH_HEADER, signEnvelope } from '@connorhoehn/service-runtime';
import type { WorkGraphQueryScope, WorkGraphQueryV2 } from '@connorhoehn/realtime-modules/work-graph';
import { WorkGraphSchemaUnsupportedError } from './subscriptionService';
import type {
  AuthenticatedWorkGraphViewer,
  StoredWorkGraphDeltaBatch,
  WorkGraphAccessDecision,
  WorkGraphAuthorization,
  WorkGraphLiveEvent,
  WorkGraphLiveSubscription,
  WorkGraphReplayResult,
  WorkGraphReplaySource,
} from './subscriptionService';

type Query = Pick<WorkGraphQueryScope, 'personId' | 'day' | 'timezone'>;

interface AuthorizationResponse extends WorkGraphAccessDecision {
  watermark: number;
  /** Echoed by a v2-capable platform. Absent means the deployment is v1-only. */
  schemaVersion?: 1 | 2;
}

/** The v2 window a request asks the platform to project, without the scope. */
function viewBody(view: WorkGraphQueryV2 | undefined): Record<string, unknown> {
  return view
    ? {
      schemaVersion: 2,
      view: { windowStart: view.windowStart, windowEnd: view.windowEnd, mode: view.mode },
    }
    : {};
}

class PlatformRequestError extends Error {
  constructor(readonly path: string, readonly status: number) {
    super(`platform work graph ${path} failed (${status})`);
    this.name = 'PlatformRequestError';
  }
}

function invalidationReason(
  access: WorkGraphAccessDecision,
): Extract<WorkGraphLiveEvent, { kind: 'invalidate' }>['reason'] {
  if (access.decision === 'unavailable') return 'source-authorization-unavailable';
  if (access.grantState === 'paused') return 'sharing-paused';
  if (access.grantState === 'stopped' || access.grantState === 'missing') return 'sharing-stopped';
  if (access.grantState === 'expired') return 'sharing-expired';
  return 'policy-changed';
}

/**
 * "Person P's projection in org O moved." Carries no content — only enough to
 * pick which open streams should go and look. Delivered best-effort over the
 * cluster's pub/sub; a missed one is caught by the safety poll.
 */
export interface WorkGraphProjectionChange {
  organizationId: string;
  actorId: string;
}

export interface WorkGraphProjectionChanges {
  /** Returns an unsubscribe. */
  subscribe(listener: (change: WorkGraphProjectionChange) => void): () => void;
}

/** distributed-core topic platform-api publishes projection changes on. */
export const WORK_GRAPH_PROJECTION_CHANGED_TOPIC = 'work-graph.projection.changed';

/**
 * One pub/sub subscription per gateway process, fanned out to every open
 * stream in memory — N open panels cost one Redis subscription, not N.
 */
export class PubSubProjectionChanges implements WorkGraphProjectionChanges {
  private readonly listeners = new Set<(change: WorkGraphProjectionChange) => void>();
  private subscriptionId: string | null = null;

  constructor(private readonly pubSub: {
    subscribe(topic: string, handler: (topic: string, payload: unknown) => void): string;
    unsubscribe(id: string): void;
  }) {}

  subscribe(listener: (change: WorkGraphProjectionChange) => void): () => void {
    this.listeners.add(listener);
    if (!this.subscriptionId) {
      this.subscriptionId = this.pubSub.subscribe(WORK_GRAPH_PROJECTION_CHANGED_TOPIC, (_topic, payload) => {
        const change = payload as Partial<WorkGraphProjectionChange> | null;
        if (typeof change?.organizationId !== 'string' || typeof change.actorId !== 'string') return;
        const parsed = { organizationId: change.organizationId, actorId: change.actorId };
        for (const each of [...this.listeners]) each(parsed);
      });
    }
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0 && this.subscriptionId) {
        const id = this.subscriptionId;
        this.subscriptionId = null;
        try { this.pubSub.unsubscribe(id); } catch { /* already gone */ }
      }
    };
  }
}

function baseUrl(value: string): string {
  return value.replace(/\/+$/, '');
}

export class PlatformWorkGraphClient implements WorkGraphAuthorization, WorkGraphReplaySource {
  private readonly url: string;
  private readonly fetchImpl: typeof fetch;
  private readonly pollIntervalMs: number;
  private readonly safetyPollMs: number;

  constructor(private readonly options: {
    platformApiUrl: string;
    serviceAuthSecret: string;
    serviceId?: string;
    fetch?: typeof fetch;
    /** How often a stream polls when no change signal is wired. */
    pollIntervalMs?: number;
    /**
     * Change signals from platform. With them a stream replays when its
     * person's projection moves, plus a slow safety poll for a missed signal;
     * without them it polls every `pollIntervalMs`, as before.
     */
    changes?: WorkGraphProjectionChanges;
    safetyPollMs?: number;
  }) {
    this.url = baseUrl(options.platformApiUrl);
    this.fetchImpl = options.fetch ?? fetch;
    this.pollIntervalMs = options.pollIntervalMs ?? 500;
    this.safetyPollMs = options.safetyPollMs ?? 30_000;
  }

  private async post<T>(path: string, body: Record<string, unknown>): Promise<T> {
    const response = await this.fetchImpl(`${this.url}/internal/work-graph/${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [SERVICE_AUTH_HEADER]: signEnvelope(body, {
          secret: this.options.serviceAuthSecret,
          serviceId: this.options.serviceId ?? 'realtime-examples',
        }),
      },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new PlatformRequestError(path, response.status);
    return response.json() as Promise<T>;
  }

  /**
   * A v1-only platform rejects the additive `schemaVersion`/`view` fields
   * outright (its request validators are exact-key). That is reported as an
   * unsupported schema rather than dressed up as a transport failure, so the
   * subscription can tell the browser the truth instead of silently serving v1.
   */
  private async postVersioned<T>(
    path: string,
    body: Record<string, unknown>,
    view: WorkGraphQueryV2 | undefined,
  ): Promise<T> {
    try {
      return await this.post<T>(path, { ...body, ...viewBody(view) });
    } catch (error) {
      if (view && error instanceof PlatformRequestError && (error.status === 400 || error.status === 404 || error.status === 501)) {
        throw new WorkGraphSchemaUnsupportedError(2);
      }
      throw error;
    }
  }

  async authorize(
    viewer: AuthenticatedWorkGraphViewer,
    query: Query,
    view?: WorkGraphQueryV2,
  ): Promise<AuthorizationResponse> {
    const response = await this.postVersioned<AuthorizationResponse>('authorize', {
      organizationId: viewer.organizationId,
      viewerId: viewer.viewerId,
      query,
    }, view);
    if (view && response.schemaVersion !== 2) throw new WorkGraphSchemaUnsupportedError(2);
    return response;
  }

  async replay(
    scope: WorkGraphQueryScope,
    request: {
      afterWatermark: number;
      throughWatermark: number;
      since: string;
      limit: number;
      view?: WorkGraphQueryV2;
      fromPolicyRevision?: string;
    },
  ): Promise<WorkGraphReplayResult> {
    const { view, ...rest } = request;
    return this.postVersioned<WorkGraphReplayResult>('replay', {
      organizationId: scope.organizationId,
      viewerId: scope.viewerId,
      query: { personId: scope.personId, day: scope.day, timezone: scope.timezone },
      ...rest,
    }, view);
  }

  async openLive(
    scope: WorkGraphQueryScope,
    _afterWatermark: number,
    onEvent: (event: WorkGraphLiveEvent) => void,
    view?: WorkGraphQueryV2,
  ): Promise<WorkGraphLiveSubscription> {
    const viewer: AuthenticatedWorkGraphViewer = {
      organizationId: scope.organizationId,
      viewerId: scope.viewerId,
      conversationIds: [],
    };
    const query = { personId: scope.personId, day: scope.day, timezone: scope.timezone };
    const initial = await this.authorize(viewer, query, view);
    if (initial.decision !== 'allow') {
      throw new Error('work graph live barrier authorization changed');
    }
    let watermark = initial.watermark;
    // The platform revision this feed is entitled to. It moves only when a
    // replay proves the new one differs by created entities alone (NFR #22).
    // It starts at the revision read WITH the barrier watermark, which can be
    // newer than the stream's label when the browser's cursor is behind
    // (NFR #67): the subscribe replay proves label -> this revision, and the
    // subscription service refuses any batch whose revision it has not
    // accepted, so this feed cannot widen what the browser is sent.
    let accepted = initial.policyRevision;
    let closed = false;
    let polling = false;
    // A signal that arrives while a poll is in flight must not be dropped: the
    // poll may have read the watermark just before the change it announces.
    let again = false;

    const poll = async (): Promise<void> => {
      if (closed) return;
      if (polling) { again = true; return; }
      polling = true;
      again = false;
      try {
        const access = await this.authorize(viewer, query, view);
        if (closed) return;
        if (access.decision !== 'allow') {
          onEvent({ kind: 'invalidate', reason: invalidationReason(access) });
          closed = true;
          return;
        }
        const moved = access.policyRevision !== accepted;
        if (!moved && access.watermark <= watermark) return;
        // Every replay names the revision this feed holds. A new node on the
        // day changes the revision (it hashes the disclosed set); the platform
        // advances the feed past it as an ordinary delta, and answers
        // `policyChanged` for anything else — a permission that moved,
        // something withdrawn, a grant or source change.
        const replay = await this.replay(scope, {
          afterWatermark: watermark,
          throughWatermark: Math.max(access.watermark, watermark),
          since: new Date(Date.now() - 30 * 60_000).toISOString(),
          limit: 1_001,
          fromPolicyRevision: accepted,
          ...(view ? { view } : {}),
        });
        if (closed) return;
        if (replay.policyChanged) {
          onEvent({ kind: 'invalidate', reason: 'policy-changed' });
          closed = true;
          return;
        }
        if (!replay.complete) {
          // Access has not moved, but the platform cannot express this change
          // as deltas (a removal, expired delta rows, a cursor from before the
          // local-day watermark packing), so the browser refetches. Calling it
          // a policy change made clients treat each ordinary update as a
          // revocation.
          onEvent({ kind: 'reset', reason: 'replay-unavailable' });
          closed = true;
          return;
        }
        for (const batch of replay.batches as StoredWorkGraphDeltaBatch[]) {
          if (closed) return;
          onEvent({ kind: 'delta', batch });
          watermark = batch.watermark;
          if (typeof batch.policyRevision === 'string') accepted = batch.policyRevision;
        }
      } catch {
        if (!closed) onEvent({ kind: 'invalidate', reason: 'source-authorization-unavailable' });
        closed = true;
      } finally {
        polling = false;
        if (again && !closed) void poll();
      }
    };
    const changes = this.options.changes;
    const unsubscribe = changes?.subscribe((change) => {
      if (change.organizationId === scope.organizationId && change.actorId === scope.personId) void poll();
    });
    const timer = setInterval(() => { void poll(); }, changes ? this.safetyPollMs : this.pollIntervalMs);
    timer.unref?.();
    return {
      barrierWatermark: initial.watermark,
      refresh() { void poll(); },
      close() {
        closed = true;
        clearInterval(timer);
        unsubscribe?.();
      },
    };
  }
}
