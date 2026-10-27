import { SERVICE_AUTH_HEADER, signEnvelope } from '@connorhoehn/service-runtime';
import type { WorkGraphQueryScope, WorkGraphQueryV2 } from '@connorhoehn/realtime-modules/work-graph';
import {
  applyWorkGraphViewPatchV2,
  type WorkGraphStreamViewV2,
  type WorkGraphViewPatchV2,
} from '@connorhoehn/realtime-modules/work-graph';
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
  WorkGraphViewV2,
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

/**
 * Only for a decision the platform actually made (`deny`). `unavailable` means
 * the platform could not decide — that is an outage, sent as a retryable
 * `reset(source-unavailable)`, never as a revocation.
 */
function invalidationReason(
  access: WorkGraphAccessDecision,
): Extract<WorkGraphLiveEvent, { kind: 'invalidate' }>['reason'] {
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
  /**
   * Revisions already announced, with when they stop counting. The same
   * revision arrives twice by design: platform-api's own signal and the
   * durable consumer's re-broadcast. One poll per revision is enough.
   */
  private readonly announced = new Map<string, number>();

  constructor(private readonly pubSub: {
    subscribe(topic: string, handler: (topic: string, payload: unknown) => void): string;
    unsubscribe(id: string): void;
  }, private readonly now: () => number = Date.now) {}

  private repeated(change: { organizationId: string; actorId: string; day?: unknown; revision?: unknown }): boolean {
    // A signal without day and revision cannot be matched; it always counts.
    if (typeof change.day !== 'string' || !Number.isSafeInteger(change.revision)) return false;
    const key = JSON.stringify([change.organizationId, change.actorId, change.day, change.revision]);
    const now = this.now();
    if ((this.announced.get(key) ?? 0) > now) return true;
    this.announced.delete(key);
    this.announced.set(key, now + 60_000);
    // Oldest first: drop what expired, and keep the map bounded regardless.
    for (const [old, until] of this.announced) {
      if (until > now && this.announced.size <= 4_096) break;
      this.announced.delete(old);
    }
    return false;
  }

  subscribe(listener: (change: WorkGraphProjectionChange) => void): () => void {
    this.listeners.add(listener);
    if (!this.subscriptionId) {
      this.subscriptionId = this.pubSub.subscribe(WORK_GRAPH_PROJECTION_CHANGED_TOPIC, (_topic, payload) => {
        const change = payload as (Partial<WorkGraphProjectionChange> & { day?: unknown; revision?: unknown }) | null;
        if (typeof change?.organizationId !== 'string' || typeof change.actorId !== 'string') return;
        if (this.repeated(change as WorkGraphProjectionChange & { day?: unknown; revision?: unknown })) return;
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

export const WORK_GRAPH_ACCESS_CHANGED_TOPIC = 'work-graph.access.changed';

/**
 * NFR #21: what the platform publishes when a sharing grant is committed
 * (created, edited, paused, resumed, stopped) — the person whose grants
 * changed — or a membership writer commits, the viewer whose memberships
 * changed. Content-free: the gateway re-checks the matching streams with
 * `/authorize`, which decides.
 */
export interface WorkGraphAccessChange {
  /** Absent on a membership signal: the gateway's membership writer knows the viewer, not the org (NFR #105). */
  organizationId?: string;
  personId?: string;
  viewerId?: string;
}

export interface WorkGraphAccessChanges {
  subscribe(listener: (change: WorkGraphAccessChange) => void): () => void;
}

/** The access-change signal over distributed-core pub/sub (same channel family as the projection signal). */
export class PubSubAccessChanges implements WorkGraphAccessChanges {
  private readonly listeners = new Set<(change: WorkGraphAccessChange) => void>();
  private subscriptionId: string | null = null;

  constructor(private readonly pubSub: {
    subscribe(topic: string, handler: (topic: string, payload: unknown) => void): string;
    unsubscribe(id: string): void;
  }) {}

  subscribe(listener: (change: WorkGraphAccessChange) => void): () => void {
    this.listeners.add(listener);
    if (!this.subscriptionId) {
      this.subscriptionId = this.pubSub.subscribe(WORK_GRAPH_ACCESS_CHANGED_TOPIC, (_topic, payload) => {
        const change = parseAccessChange(payload);
        if (!change) return;
        for (const each of [...this.listeners]) each(change);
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

export function parseAccessChange(payload: unknown): WorkGraphAccessChange | null {
  const change = payload as Partial<WorkGraphAccessChange> | null;
  if (!change || typeof change !== 'object') return null;
  if (change.organizationId !== undefined && typeof change.organizationId !== 'string') return null;
  if (change.personId !== undefined && typeof change.personId !== 'string') return null;
  if (change.viewerId !== undefined && typeof change.viewerId !== 'string') return null;
  // An org-less signal must name a viewer; otherwise it would match every stream.
  if (!change.organizationId && !change.viewerId) return null;
  return {
    ...(change.organizationId ? { organizationId: change.organizationId } : {}),
    ...(change.personId ? { personId: change.personId } : {}),
    ...(change.viewerId ? { viewerId: change.viewerId } : {}),
  };
}

/** A platform call that has not answered in this long is treated as an outage. */
const PLATFORM_TIMEOUT_MS = 10_000;

/** The live feed's one-call answer (platform >= 5076f52). */
interface FeedReplayResponse extends WorkGraphReplayResult {
  access?: AuthorizationResponse;
  viewId?: string;
  baseViewId?: string;
  view?: WorkGraphViewV2;
  viewPatch?: WorkGraphViewPatchV2;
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

  /**
   * NFR #94/#95: one change signal made every open stream of that person ask
   * the platform for the same replay at the same moment — 25 streams, 25 full
   * graph + view builds, and under that burst most of them timed out. Streams
   * that ask the identical question (viewer, scope, window, watermark, the
   * base view they hold) now share one call. `since` is a 30-minute age guard
   * computed per call, so it is left out of the key. Each stream gets its own
   * copy: they go on to patch their held views independently.
   */
  private async postFeedShared(body: Record<string, unknown>): Promise<FeedReplayResponse> {
    const { since: _since, ...identity } = body;
    const key = JSON.stringify(identity);
    let pending = this.feedInFlight.get(key);
    if (!pending) {
      pending = this.post<FeedReplayResponse>('replay', body)
        .finally(() => { this.feedInFlight.delete(key); });
      this.feedInFlight.set(key, pending);
    }
    return structuredClone(await pending);
  }

  private readonly feedInFlight = new Map<string, Promise<FeedReplayResponse>>();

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
      signal: AbortSignal.timeout(PLATFORM_TIMEOUT_MS),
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

    // The view this feed last received from the platform, and its id there:
    // the next call asks for a patch against it (item 70). Only this feed
    // holds it; a platform replica that does not know the id answers whole.
    let heldView: WorkGraphViewV2 | undefined;
    let heldViewId: string | undefined;
    // Falls back to authorize + replay against a platform without `feed`.
    let feedSupported = true;
    const since = () => new Date(Date.now() - 30 * 60_000).toISOString();

    const stop = (event: WorkGraphLiveEvent): void => {
      onEvent(event);
      closed = true;
    };

    /** Access, then the replay, in one call: the platform's answer carries both. */
    const pollFeed = async (): Promise<boolean> => {
      let replay: FeedReplayResponse;
      try {
        // Plain post: a 400 here means "no feed support", not an unsupported schema.
        replay = await this.postFeedShared({
          organizationId: scope.organizationId,
          viewerId: scope.viewerId,
          query,
          afterWatermark: watermark,
          throughWatermark: watermark,
          since: since(),
          limit: 1_001,
          fromPolicyRevision: accepted,
          ...viewBody(view),
          feed: 1,
          ...(heldViewId ? { baseViewId: heldViewId } : {}),
        });
      } catch (error) {
        if (error instanceof PlatformRequestError && error.status === 400) {
          feedSupported = false;
          return false;
        }
        throw error;
      }
      if (closed) return true;
      const access = replay.access;
      if (!access) {
        feedSupported = false;
        return false;
      }
      if (access.decision === 'unavailable') { stop({ kind: 'reset', reason: 'source-unavailable' }); return true; }
      if (access.decision !== 'allow') { stop({ kind: 'invalidate', reason: invalidationReason(access) }); return true; }
      if (replay.policyChanged) { stop({ kind: 'invalidate', reason: 'policy-changed' }); return true; }
      if (!replay.complete) { stop({ kind: 'reset', reason: 'replay-unavailable' }); return true; }
      if (replay.batches.length === 0) return true;
      let resolved: WorkGraphViewV2 | undefined;
      if (view) {
        if (replay.view) {
          resolved = replay.view;
        } else if (replay.viewPatch && heldView && replay.baseViewId === heldViewId) {
          resolved = (applyWorkGraphViewPatchV2(
            heldView as unknown as WorkGraphStreamViewV2,
            replay.viewPatch,
          ) ?? undefined) as WorkGraphViewV2 | undefined;
        }
        if (!resolved) {
          // A patch this feed cannot apply (it should not happen: the
          // platform only patches against the id we named). Forget the base
          // and ask again at the same watermark; that answer is whole.
          heldView = undefined;
          heldViewId = undefined;
          again = true;
          return true;
        }
        heldView = resolved;
        heldViewId = replay.viewId;
      }
      for (const batch of replay.batches) {
        if (closed) return true;
        onEvent({ kind: 'delta', batch: resolved ? { ...batch, view: resolved } : batch, access });
        watermark = batch.watermark;
        if (typeof batch.policyRevision === 'string') accepted = batch.policyRevision;
      }
      return true;
    };

    /** The two-call path, for a platform that predates `feed`. */
    const pollLegacy = async (): Promise<void> => {
      const access = await this.authorize(viewer, query, view);
      if (closed) return;
      if (access.decision === 'unavailable') return stop({ kind: 'reset', reason: 'source-unavailable' });
      if (access.decision !== 'allow') return stop({ kind: 'invalidate', reason: invalidationReason(access) });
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
        since: since(),
        limit: 1_001,
        fromPolicyRevision: accepted,
        ...(view ? { view } : {}),
      });
      if (closed) return;
      if (replay.policyChanged) return stop({ kind: 'invalidate', reason: 'policy-changed' });
      if (!replay.complete) {
        // Access has not moved, but the platform cannot express this change
        // as deltas (a removal, expired delta rows, a cursor from before the
        // local-day watermark packing), so the browser refetches. Calling it
        // a policy change made clients treat each ordinary update as a
        // revocation.
        return stop({ kind: 'reset', reason: 'replay-unavailable' });
      }
      for (const batch of replay.batches as StoredWorkGraphDeltaBatch[]) {
        if (closed) return;
        onEvent({ kind: 'delta', batch });
        watermark = batch.watermark;
        if (typeof batch.policyRevision === 'string') accepted = batch.policyRevision;
      }
    };

    const poll = async (): Promise<void> => {
      if (closed) return;
      if (polling) { again = true; return; }
      polling = true;
      again = false;
      try {
        if (!(feedSupported && await pollFeed())) await pollLegacy();
      } catch {
        // 5xx, timeout, refused, a platform that is not up yet: nothing about
        // access is known, so the browser keeps its graph and refetches with
        // backoff. Only a decision the platform made (deny, a revision it
        // refused to advance) is sent as a revocation.
        if (!closed) stop({ kind: 'reset', reason: 'source-unavailable' });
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
