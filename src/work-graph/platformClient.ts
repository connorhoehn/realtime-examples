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

function baseUrl(value: string): string {
  return value.replace(/\/+$/, '');
}

export class PlatformWorkGraphClient implements WorkGraphAuthorization, WorkGraphReplaySource {
  private readonly url: string;
  private readonly fetchImpl: typeof fetch;
  private readonly pollIntervalMs: number;

  constructor(private readonly options: {
    platformApiUrl: string;
    serviceAuthSecret: string;
    serviceId?: string;
    fetch?: typeof fetch;
    pollIntervalMs?: number;
  }) {
    this.url = baseUrl(options.platformApiUrl);
    this.fetchImpl = options.fetch ?? fetch;
    this.pollIntervalMs = options.pollIntervalMs ?? 500;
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
    if (initial.decision !== 'allow' || initial.policyRevision !== scope.policyRevision) {
      throw new Error('work graph live barrier authorization changed');
    }
    let watermark = initial.watermark;
    let closed = false;
    let polling = false;

    const poll = async (): Promise<void> => {
      if (closed || polling) return;
      polling = true;
      try {
        const access = await this.authorize(viewer, query, view);
        if (closed) return;
        if (access.decision !== 'allow') {
          onEvent({ kind: 'invalidate', reason: invalidationReason(access) });
          closed = true;
          return;
        }
        if (access.policyRevision !== scope.policyRevision) {
          onEvent({ kind: 'invalidate', reason: 'policy-changed' });
          closed = true;
          return;
        }
        if (access.watermark <= watermark) return;
        const replay = await this.replay(scope, {
          afterWatermark: watermark,
          throughWatermark: access.watermark,
          since: new Date(Date.now() - 30 * 60_000).toISOString(),
          limit: 1_001,
          ...(view ? { view } : {}),
        });
        if (!replay.complete) {
          // Access was just re-checked above and has not moved: this is a
          // change the platform will not delta-encode (every change on a
          // non-UTC day), so the browser refetches. Calling it a policy change
          // made clients treat each ordinary update as a revocation.
          onEvent({ kind: 'reset', reason: 'replay-unavailable' });
          closed = true;
          return;
        }
        for (const batch of replay.batches as StoredWorkGraphDeltaBatch[]) {
          if (closed) return;
          onEvent({ kind: 'delta', batch });
          watermark = batch.watermark;
        }
      } catch {
        if (!closed) onEvent({ kind: 'invalidate', reason: 'source-authorization-unavailable' });
        closed = true;
      } finally {
        polling = false;
      }
    };
    const timer = setInterval(() => { void poll(); }, this.pollIntervalMs);
    timer.unref?.();
    return {
      barrierWatermark: initial.watermark,
      close() {
        closed = true;
        clearInterval(timer);
      },
    };
  }
}
