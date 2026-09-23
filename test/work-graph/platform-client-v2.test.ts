import type { WorkGraphQueryScope, WorkGraphQueryV2 } from '@connorhoehn/realtime-modules/work-graph';

import { PlatformWorkGraphClient } from '../../src/work-graph/platformClient';
import { WorkGraphSchemaUnsupportedError } from '../../src/work-graph/subscriptionService';

const viewer = { viewerId: 'viewer-1', organizationId: 'org-1', conversationIds: [] as string[] };
const query = { personId: 'person-1', day: '2026-09-19', timezone: 'America/New_York' };
const scope: WorkGraphQueryScope = { ...viewer, ...query, policyRevision: 'policy-1' };
const view: WorkGraphQueryV2 = {
  schemaVersion: 2,
  ...query,
  windowStart: '2026-09-19T15:30:00.000Z',
  windowEnd: '2026-09-19T16:00:00.000Z',
  mode: 'live',
};

function client(respond: (path: string, body: Record<string, unknown>) => { status: number; json: unknown }) {
  const calls: Array<{ path: string; body: Record<string, unknown> }> = [];
  const fetchImpl = (async (url: string, init: { body: string }) => {
    const path = String(url).split('/internal/work-graph/')[1];
    const body = JSON.parse(init.body) as Record<string, unknown>;
    calls.push({ path, body });
    const result = respond(path, body);
    return {
      ok: result.status >= 200 && result.status < 300,
      status: result.status,
      json: async () => result.json,
    };
  }) as unknown as typeof fetch;
  return {
    calls,
    instance: new PlatformWorkGraphClient({
      platformApiUrl: 'http://platform-api:3001',
      serviceAuthSecret: 'test-only-service-auth-secret-32-bytes-long',
      fetch: fetchImpl,
    }),
  };
}

describe('PlatformWorkGraphClient schema version forwarding', () => {
  it('sends no version fields for a v1 replay', async () => {
    const harness = client(() => ({ status: 200, json: { batches: [], complete: true } }));
    await harness.instance.replay(scope, { afterWatermark: 0, throughWatermark: 1, since: '2026-09-19T15:00:00.000Z', limit: 10 });

    expect(harness.calls[0].path).toBe('replay');
    expect(harness.calls[0].body).not.toHaveProperty('schemaVersion');
    expect(harness.calls[0].body).not.toHaveProperty('view');
  });

  it('forwards the window on the internal authorize and replay routes for v2', async () => {
    const harness = client((path) => path === 'authorize'
      ? { status: 200, json: { decision: 'allow', grantState: 'active', policyRevision: 'policy-1', watermark: 3, schemaVersion: 2 } }
      : { status: 200, json: { batches: [], complete: true } });

    await harness.instance.authorize(viewer, query, view);
    await harness.instance.replay(scope, {
      afterWatermark: 0, throughWatermark: 1, since: '2026-09-19T15:00:00.000Z', limit: 10, view,
    });

    for (const call of harness.calls) {
      expect(call.body.schemaVersion).toBe(2);
      expect(call.body.view).toEqual({ windowStart: view.windowStart, windowEnd: view.windowEnd, mode: 'live' });
    }
  });

  it('reports a v1-only platform that rejects the additive fields', async () => {
    const harness = client(() => ({ status: 400, json: { error: 'INVALID_REQUEST' } }));
    await expect(harness.instance.authorize(viewer, query, view)).rejects.toBeInstanceOf(WorkGraphSchemaUnsupportedError);
  });

  it('reports a platform that answers a v2 request without echoing the version', async () => {
    const harness = client(() => ({
      status: 200,
      json: { decision: 'allow', grantState: 'active', policyRevision: 'policy-1', watermark: 3 },
    }));
    await expect(harness.instance.authorize(viewer, query, view)).rejects.toBeInstanceOf(WorkGraphSchemaUnsupportedError);
  });

  it('still surfaces a genuine transport failure as such, not as an unsupported schema', async () => {
    const harness = client(() => ({ status: 503, json: {} }));
    await expect(harness.instance.authorize(viewer, query, view)).rejects.not.toBeInstanceOf(WorkGraphSchemaUnsupportedError);
  });

  it('reports an incomplete live replay as a reset, not a policy change', async () => {
    // What platform-api answers for every change on a non-UTC local day: access
    // unchanged, watermark moved, `complete: false`.
    let watermark = 3;
    const harness = client((path) => path === 'authorize'
      ? { status: 200, json: { decision: 'allow', grantState: 'active', policyRevision: 'policy-1', watermark, schemaVersion: 2 } }
      : { status: 200, json: { batches: [], complete: false, schemaVersion: 2 } });
    const fast = new PlatformWorkGraphClient({
      platformApiUrl: 'http://platform-api:3001',
      serviceAuthSecret: 'test-only-service-auth-secret-32-bytes-long',
      fetch: (harness.instance as unknown as { fetchImpl: typeof fetch }).fetchImpl,
      pollIntervalMs: 5,
    });
    const events: unknown[] = [];
    const received = new Promise<void>((resolve) => {
      void fast.openLive(scope, 3, (event) => { events.push(event); resolve(); }, view).then((live) => {
        watermark = 4;
        return live;
      });
    });
    await received;
    expect(events).toEqual([{ kind: 'reset', reason: 'replay-unavailable' }]);
  });
});
