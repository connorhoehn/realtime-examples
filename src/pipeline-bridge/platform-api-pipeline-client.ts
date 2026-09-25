// src/pipeline-bridge/platform-api-pipeline-client.ts
//
// GAP-1 / GAP-2 fix (PIPELINE-DURABILITY-AUDIT.md):
//
//   Implements the `pipelineModule` interface expected by PipelineService via
//   HTTP calls to platform-api. Wired via
//   `pipelineService.setPipelineModule(client)` in server.ts when
//   PLATFORM_API_URL is set.
//
//   Covered methods:
//     trigger(pipelineId, definition, triggerPayload, triggeredBy)
//       → POST /api/pipelines/:pipelineId/runs
//     getRun(runId)
//       → GET  /api/pipelines/_/runs/:runId  (runId-only path; pipelineId '_'
//              is accepted by platform-api's run-detail route via getStoredRun)
//     getHistory(runId, fromVersion)
//       → GET  /api/pipelines/_/runs/:runId/history?fromVersion=N
//     cancelRun (cancelHandler shim): (runId) → POST /api/pipelines/:runId/cancel
//     resolveApproval (resolveApprovalHandler shim):
//       (runId, stepId, userId, decision, comment?) → POST /api/pipelines/:runId/approvals
//
//   Authentication: uses SERVICE_AUTH_HEADER from @connorhoehn/service-runtime,
//   same secret as the event-bus-subscriber pattern (signEnvelope over empty body
//   for GET/DELETE, over JSON body for POST).
//
//   NOTE — pipelineId context for getRun / getHistory:
//     platform-api's route is `GET /api/pipelines/:pipelineId/runs/:runId/history`.
//     The gateway's PipelineService only passes `runId` to getHistory. To survive
//     future platform-api changes that validate `:pipelineId` against the stored
//     run, this client maintains a runId → pipelineId cache populated from
//     `trigger()` (where pipelineId is known) and from `getRun()` responses
//     (which include `pipelineId`). When the cache misses, we fall back to '_'
//     as before — this matches the current platform-api behaviour, which only
//     reads `:pipelineId` for the persistent-store fallback via
//     `getStoredRun(pipelineId, runId)` and does not strictly validate it.

// @ts-ignore — under tsc Node16 moduleResolution the file:-installed
// @connorhoehn/service-runtime sibling lacks an `exports` map so TS can't
// resolve types here; runtime resolution works fine via npm.
import { signEnvelope, SERVICE_AUTH_HEADER } from '@connorhoehn/service-runtime';

// ---------------------------------------------------------------------------
// Module-scoped service-auth config — same pattern as event-bus-subscriber.
// Loaded once at startup; rotation requires a process restart (kubectl
// rollout restart is the operator path, matching the rest of the gateway).
// ---------------------------------------------------------------------------
const SERVICE_AUTH_SECRET: string | undefined =
  (process.env.SERVICE_AUTH_SECRET || '').trim() || undefined;
const SERVICE_AUTH_SERVICE_ID: string =
  (process.env.SERVICE_AUTH_SERVICE_ID || '').trim() || 'realtime-examples';

function buildAuthHeaders(body: string | object): Record<string, string> {
  if (!SERVICE_AUTH_SECRET) return {};
  return {
    [SERVICE_AUTH_HEADER]: signEnvelope(body, {
      secret: SERVICE_AUTH_SECRET,
      serviceId: SERVICE_AUTH_SERVICE_ID,
    }),
  };
}

function normalizeUrl(url: string): string {
  return url.replace(/\/+$/, '');
}

// ---------------------------------------------------------------------------
// PlatformApiPipelineClient
// ---------------------------------------------------------------------------

export interface PlatformApiPipelineClientOpts {
  /** Base URL of platform-api, e.g. http://platform-api:3000 */
  platformApiUrl: string;
  logger?: any;
  /** Injected for unit tests; defaults to global fetch. */
  _fetch?: typeof fetch;
}

export class PlatformApiPipelineClient {
  private readonly baseUrl: string;
  private readonly log: any;
  private readonly fetchImpl: typeof fetch;
  /**
   * runId → pipelineId cache. Populated from trigger() (we know the
   * pipelineId because the caller passed it) and from getRun() responses
   * (the run snapshot carries `pipelineId`). Used by getRun + getHistory
   * to send the real pipelineId when known instead of the '_' placeholder.
   *
   * Bounded to PIPELINE_ID_CACHE_LIMIT entries with naive FIFO eviction —
   * this is best-effort context, not a correctness boundary.
   */
  private readonly pipelineIdByRunId: Map<string, string> = new Map();
  private static readonly PIPELINE_ID_CACHE_LIMIT = 1024;

  constructor(opts: PlatformApiPipelineClientOpts) {
    if (!opts.platformApiUrl) throw new Error('PlatformApiPipelineClient: platformApiUrl required');
    this.baseUrl = normalizeUrl(opts.platformApiUrl);
    this.log = opts.logger || console;
    // eslint-disable-next-line no-undef
    this.fetchImpl =
      opts._fetch ||
      (typeof fetch === 'function'
        ? fetch
        : (() => {
            throw new Error(
              'PlatformApiPipelineClient: global fetch unavailable (Node >=18 required)',
            );
          }) as any);

    if (!SERVICE_AUTH_SECRET) {
      this.log.warn?.(
        '[platform-api-pipeline-client] SERVICE_AUTH_SECRET unset — outbound calls will be unsigned',
      );
    }
  }

  /**
   * Remember the pipelineId associated with a runId so subsequent getRun /
   * getHistory calls can supply it in the URL path rather than the '_'
   * placeholder. Naive FIFO eviction keeps memory bounded.
   *
   * Visible for tests.
   */
  _rememberPipelineId(runId: string, pipelineId: string | undefined | null): void {
    if (!runId || !pipelineId || pipelineId === '_') return;
    if (this.pipelineIdByRunId.has(runId)) {
      // Refresh insertion order so this entry survives eviction longer.
      this.pipelineIdByRunId.delete(runId);
    } else if (
      this.pipelineIdByRunId.size >= PlatformApiPipelineClient.PIPELINE_ID_CACHE_LIMIT
    ) {
      const oldest = this.pipelineIdByRunId.keys().next().value;
      if (oldest !== undefined) this.pipelineIdByRunId.delete(oldest);
    }
    this.pipelineIdByRunId.set(runId, pipelineId);
  }

  /** Look up the cached pipelineId for a runId, or '_' if unknown. */
  private _pipelineIdFor(runId: string): string {
    return this.pipelineIdByRunId.get(runId) || '_';
  }

  // --------------------------------------------------------------------------
  // trigger — POST /api/pipelines/:pipelineId/runs
  // --------------------------------------------------------------------------

  async trigger(
    pipelineId: string,
    definition?: any,
    triggerPayload?: any,
    triggeredBy?: any,
    opts: { onBehalfOf?: { userId: string; orgId: string | null } } = {},
  ): Promise<{ runId: string }> {
    // `onBehalfOf` is the person on the WebSocket that asked for the run, from
    // the connection's VERIFIED session (never the client's own `triggeredBy`).
    // It travels inside the signed body: platform-api checks the signature and
    // runs the trigger as that person and organization (NFR #72). Without it
    // the run was credited to `dev-user` with no organization and never got a
    // work-graph node. The body OBJECT is signed — service-auth canonicalises
    // objects to sorted-key JSON, which is what the receiver re-derives from
    // its parsed body; a signed string would only match by key-order luck.
    const body = {
      ...(definition ? { definition } : {}),
      ...(triggerPayload ? { triggerPayload } : {}),
      ...(opts.onBehalfOf ? { onBehalfOf: opts.onBehalfOf } : {}),
    };
    const bodyStr = JSON.stringify(body);
    const url = `${this.baseUrl}/api/pipelines/${encodeURIComponent(pipelineId)}/runs`;

    const resp = await this.fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...buildAuthHeaders(body),
      },
      body: bodyStr,
    });

    if (!resp.ok) {
      const errBody = await resp.text().catch(() => '');
      throw new Error(
        `[platform-api-pipeline-client] trigger failed HTTP ${resp.status}: ${errBody}`,
      );
    }

    const json = (await resp.json()) as any;
    const runId: string = json?.runId;
    if (!runId) {
      throw new Error(
        '[platform-api-pipeline-client] trigger response missing runId',
      );
    }
    // Cache the pipelineId so getRun / getHistory can route to the real
    // pipelineId path instead of the '_' placeholder.
    this._rememberPipelineId(runId, pipelineId);
    return { runId };
  }

  // --------------------------------------------------------------------------
  // authorizeRunAccess — POST /internal/pipeline-access/authorize (NFR #142)
  // --------------------------------------------------------------------------

  /**
   * May this user subscribe to a run's channel? The run's owner, or a reader
   * of its document under platform's `document:read` policy. Service-signed;
   * a timeout or an error is thrown, and the caller refuses.
   */
  async authorizeRunAccess(body: {
    organizationId: string;
    userId: string;
    runId?: string;
    documentId?: string;
    /** Media photo editor: may this user read the catalog photo (its `photo:<id>` channel)? */
    photoId?: string;
    /** NFR #172: the work graph the socket has open, so a run it shows is allowed. */
    graphs?: Array<{ personId: string; day: string; timezone: string }>;
  }): Promise<{ allow: boolean; ownerId?: string; documentId?: string; reason?: string; via?: string }> {
    const resp = await this.fetchImpl(`${this.baseUrl}/internal/pipeline-access/authorize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...buildAuthHeaders(body) },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(body.graphs ? 6000 : 3000),
    });
    if (!resp.ok) {
      const errBody = await resp.text().catch(() => '');
      throw new Error(`[platform-api-pipeline-client] authorizeRunAccess failed HTTP ${resp.status}: ${errBody}`);
    }
    const out = (await resp.json()) as any;
    return {
      allow: out?.allow === true,
      ...(typeof out?.ownerId === 'string' && out.ownerId ? { ownerId: out.ownerId } : {}),
      ...(typeof out?.documentId === 'string' && out.documentId ? { documentId: out.documentId } : {}),
      ...(typeof out?.reason === 'string' ? { reason: out.reason } : {}),
      ...(out?.via === 'work-graph' ? { via: 'work-graph' } : {}),
    };
  }

  // --------------------------------------------------------------------------
  // getRun — GET /api/pipelines/_/runs/:runId
  // --------------------------------------------------------------------------

  async getRun(runId: string): Promise<any> {
    const pipelineIdSlug = encodeURIComponent(this._pipelineIdFor(runId));
    const url = `${this.baseUrl}/api/pipelines/${pipelineIdSlug}/runs/${encodeURIComponent(runId)}`;
    const resp = await this.fetchImpl(url, {
      method: 'GET',
      headers: buildAuthHeaders(''),
    });

    if (resp.status === 404) return null;

    if (!resp.ok) {
      const errBody = await resp.text().catch(() => '');
      throw new Error(
        `[platform-api-pipeline-client] getRun failed HTTP ${resp.status}: ${errBody}`,
      );
    }

    const run = (await resp.json()) as any;
    // Run snapshot carries pipelineId — populate the cache so a subsequent
    // getHistory() call for this runId can use the real pipelineId even
    // when this process didn't originate the run via trigger().
    if (run && typeof run === 'object' && typeof run.pipelineId === 'string') {
      this._rememberPipelineId(runId, run.pipelineId);
    }
    return run;
  }

  // --------------------------------------------------------------------------
  // getHistory — GET /api/pipelines/_/runs/:runId/history?fromVersion=N
  //
  // GAP-2 fix: delegates to platform-api's DC PipelineModule event log over
  // HTTP rather than the in-process in-memory mock.
  // --------------------------------------------------------------------------

  async getHistory(runId: string, fromVersion: number = 0): Promise<any[]> {
    const pipelineIdSlug = encodeURIComponent(this._pipelineIdFor(runId));
    const url =
      `${this.baseUrl}/api/pipelines/${pipelineIdSlug}/runs/${encodeURIComponent(runId)}/history` +
      `?fromVersion=${encodeURIComponent(String(fromVersion))}`;
    const resp = await this.fetchImpl(url, {
      method: 'GET',
      headers: buildAuthHeaders(''),
    });

    if (resp.status === 404) return [];

    if (!resp.ok) {
      const errBody = await resp.text().catch(() => '');
      throw new Error(
        `[platform-api-pipeline-client] getHistory failed HTTP ${resp.status}: ${errBody}`,
      );
    }

    const events = await resp.json();
    return Array.isArray(events) ? events : [];
  }

  // --------------------------------------------------------------------------
  // cancelRun — POST /api/pipelines/:runId/cancel
  //
  // Returned as a bound function suitable for PipelineService.setCancelHandler.
  // --------------------------------------------------------------------------

  async cancelRun(runId: string, _reason?: string): Promise<void> {
    const body: Record<string, unknown> = {};
    if (_reason) body.reason = _reason;
    const bodyStr = JSON.stringify(body);
    const url = `${this.baseUrl}/api/pipelines/${encodeURIComponent(runId)}/cancel`;

    const resp = await this.fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...buildAuthHeaders(bodyStr),
      },
      body: bodyStr,
    });

    if (!resp.ok && resp.status !== 204) {
      const errBody = await resp.text().catch(() => '');
      throw new Error(
        `[platform-api-pipeline-client] cancel failed HTTP ${resp.status}: ${errBody}`,
      );
    }
  }

  // --------------------------------------------------------------------------
  // resolveApproval — POST /api/pipelines/:runId/approvals
  //
  // Returned as a bound function suitable for PipelineService.setResolveApprovalHandler.
  // --------------------------------------------------------------------------

  async resolveApproval(
    runId: string,
    stepId: string,
    _userId: string,
    decision: 'approve' | 'reject',
    comment?: string,
  ): Promise<void> {
    const body: Record<string, unknown> = { stepId, decision };
    if (comment) body.comment = comment;
    const bodyStr = JSON.stringify(body);
    const url = `${this.baseUrl}/api/pipelines/${encodeURIComponent(runId)}/approvals`;

    const resp = await this.fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...buildAuthHeaders(bodyStr),
      },
      body: bodyStr,
    });

    if (!resp.ok && resp.status !== 204) {
      const errBody = await resp.text().catch(() => '');
      throw new Error(
        `[platform-api-pipeline-client] resolveApproval failed HTTP ${resp.status}: ${errBody}`,
      );
    }
  }
}

/**
 * Build a PlatformApiPipelineClient from environment variables and wire it
 * onto the PipelineService. Call this from server.ts after PipelineService
 * construction.
 *
 * @returns true if wired, false if PLATFORM_API_URL is absent (dev mode).
 */
export function wirePlatformApiPipelineClient(
  pipelineService: any,
  opts: { logger?: any } = {},
): boolean {
  const platformApiUrl = (process.env.PLATFORM_API_URL || '').trim();
  if (!platformApiUrl) {
    opts.logger?.warn?.(
      '[pipeline] PLATFORM_API_URL unset — pipelineModule stays null; ' +
        'trigger/cancel/resolveApproval/getRun/getHistory will use dev mocks',
    );
    return false;
  }

  const client = new PlatformApiPipelineClient({ platformApiUrl, logger: opts.logger });

  pipelineService.setPipelineModule(client);

  // Wire cancel and resolveApproval handlers as bound closures so they match
  // the expected function signatures (no `this` context required).
  pipelineService.setCancelHandler((runId: string) => client.cancelRun(runId));
  pipelineService.setResolveApprovalHandler(
    (
      runId: string,
      stepId: string,
      userId: string,
      decision: 'approve' | 'reject',
      comment?: string,
    ) => client.resolveApproval(runId, stepId, userId, decision, comment),
  );

  opts.logger?.info?.(
    `[pipeline] pipelineModule wired → platform-api at ${platformApiUrl}`,
  );
  return true;
}
