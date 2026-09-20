import { SERVICE_AUTH_HEADER, signEnvelope } from '@connorhoehn/service-runtime';
import type { WorkGraphQueryScope } from '@connorhoehn/realtime-modules/work-graph';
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
    if (!response.ok) throw new Error(`platform work graph ${path} failed (${response.status})`);
    return response.json() as Promise<T>;
  }

  async authorize(viewer: AuthenticatedWorkGraphViewer, query: Query): Promise<AuthorizationResponse> {
    return this.post<AuthorizationResponse>('authorize', {
      organizationId: viewer.organizationId,
      viewerId: viewer.viewerId,
      query,
    });
  }

  async replay(
    scope: WorkGraphQueryScope,
    request: { afterWatermark: number; throughWatermark: number; since: string; limit: number },
  ): Promise<WorkGraphReplayResult> {
    return this.post<WorkGraphReplayResult>('replay', {
      organizationId: scope.organizationId,
      viewerId: scope.viewerId,
      query: { personId: scope.personId, day: scope.day, timezone: scope.timezone },
      ...request,
    });
  }

  async openLive(
    scope: WorkGraphQueryScope,
    _afterWatermark: number,
    onEvent: (event: WorkGraphLiveEvent) => void,
  ): Promise<WorkGraphLiveSubscription> {
    const viewer: AuthenticatedWorkGraphViewer = {
      organizationId: scope.organizationId,
      viewerId: scope.viewerId,
      conversationIds: [],
    };
    const query = { personId: scope.personId, day: scope.day, timezone: scope.timezone };
    const initial = await this.authorize(viewer, query);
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
        const access = await this.authorize(viewer, query);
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
        });
        if (!replay.complete) {
          onEvent({ kind: 'invalidate', reason: 'policy-changed' });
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
