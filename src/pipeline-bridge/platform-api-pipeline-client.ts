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
//     The gateway's PipelineService only passes `runId` to getHistory. We use '_'
//     as the :pipelineId placeholder and rely on the platform-api bridge's
//     `getHistory` implementation (which is keyed by runId alone in the DC
//     PipelineModule). If platform-api adds strict :pipelineId validation, callers
//     will need to supply it — leave a TODO below.
//
// TODO(platform-api): if /api/pipelines/:pipelineId/runs/:runId/history ever
//   validates that :pipelineId matches the run record, the gateway must pass the
//   real pipelineId through PipelineService.handleGetHistory and on to this
//   method. For now '_' is safe because platform-api reads pipelineId only for
//   audit context and does not validate it against the stored run.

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
  (process.env.SERVICE_AUTH_SERVICE_ID || '').trim() || 'websocket-gateway';

function buildAuthHeaders(bodyStr: string): Record<string, string> {
  if (!SERVICE_AUTH_SECRET) return {};
  return {
    [SERVICE_AUTH_HEADER]: signEnvelope(bodyStr, {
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

  // --------------------------------------------------------------------------
  // trigger — POST /api/pipelines/:pipelineId/runs
  // --------------------------------------------------------------------------

  async trigger(
    pipelineId: string,
    definition?: any,
    triggerPayload?: any,
    triggeredBy?: any,
  ): Promise<{ runId: string }> {
    const body = {
      ...(definition ? { definition } : {}),
      ...(triggerPayload ? { triggerPayload } : {}),
    };
    const bodyStr = JSON.stringify(body);
    const url = `${this.baseUrl}/api/pipelines/${encodeURIComponent(pipelineId)}/runs`;

    const resp = await this.fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...buildAuthHeaders(bodyStr),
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
    return { runId };
  }

  // --------------------------------------------------------------------------
  // getRun — GET /api/pipelines/_/runs/:runId
  // --------------------------------------------------------------------------

  async getRun(runId: string): Promise<any> {
    const url = `${this.baseUrl}/api/pipelines/_/runs/${encodeURIComponent(runId)}`;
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

    return resp.json();
  }

  // --------------------------------------------------------------------------
  // getHistory — GET /api/pipelines/_/runs/:runId/history?fromVersion=N
  //
  // GAP-2 fix: delegates to platform-api's DC PipelineModule event log over
  // HTTP rather than the in-process in-memory mock.
  // --------------------------------------------------------------------------

  async getHistory(runId: string, fromVersion: number = 0): Promise<any[]> {
    const url =
      `${this.baseUrl}/api/pipelines/_/runs/${encodeURIComponent(runId)}/history` +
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
