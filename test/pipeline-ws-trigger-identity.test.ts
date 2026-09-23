// NFR #72 — a run triggered over the WebSocket is credited to the person on
// the socket (verified user id + organization), forwarded to platform-api
// inside the signed body; the client's own `triggeredBy` is never identity.
import { EventEmitter } from 'events';
import { verifyEnvelope, SERVICE_AUTH_HEADER } from '@connorhoehn/service-runtime';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const PipelineService = require('../src/services/pipeline-service');

const noop = { debug() {}, info() {}, warn() {}, error() {} };

function router(ctx: Record<string, { userId: string; orgId?: string | null }>) {
  return {
    sendToClient() {}, async sendToChannel() {}, async subscribeToChannel() {}, async unsubscribeFromChannel() {},
    getClientData: (id: string) => (ctx[id] ? { clientId: id, userContext: ctx[id] } : null),
  };
}

describe('WS trigger identity (NFR #72)', () => {
  test('forwards the verified socket user + org, not the client-claimed triggeredBy', async () => {
    const trigger = jest.fn(async () => ({ runId: 'r1' }));
    const svc = new PipelineService(router({ c1: { userId: 'connor', orgId: 'dev-org' } }), noop, null, {
      eventSource: new EventEmitter(),
    });
    svc.pipelineModule = { trigger };
    await svc.handleAction('c1', 'trigger', {
      pipelineId: 'p1', triggerPayload: { documentId: 'audit-x' }, triggeredBy: { userId: 'frank' },
    });
    expect(trigger).toHaveBeenCalledTimes(1);
    const args = trigger.mock.calls[0] as unknown[];
    expect(args[4]).toEqual({ onBehalfOf: { userId: 'connor', orgId: 'dev-org' } });
  });

  test('an org-less socket forwards orgId null (platform never invents one)', async () => {
    const trigger = jest.fn(async () => ({ runId: 'r1' }));
    const svc = new PipelineService(router({ c1: { userId: 'connor' } }), noop, null, { eventSource: new EventEmitter() });
    svc.pipelineModule = { trigger };
    await svc.handleAction('c1', 'trigger', { pipelineId: 'p1' });
    expect((trigger.mock.calls[0] as unknown[])[4]).toEqual({ onBehalfOf: { userId: 'connor', orgId: null } });
  });

  test('a socket with no verified user forwards no identity', async () => {
    const trigger = jest.fn(async () => ({ runId: 'r1' }));
    const svc = new PipelineService(router({}), noop, null, { eventSource: new EventEmitter() });
    svc.pipelineModule = { trigger };
    await svc.handleAction('c9', 'trigger', { pipelineId: 'p1', triggeredBy: { userId: 'frank' } });
    expect((trigger.mock.calls[0] as unknown[]).length).toBe(4);
  });

  test('the client signs onBehalfOf into the body platform-api verifies', async () => {
    process.env.SERVICE_AUTH_SECRET = 'nfr72-secret';
    let client: any;
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { PlatformApiPipelineClient } = require('../src/pipeline-bridge/platform-api-pipeline-client');
      const seen: { init?: RequestInit }[] = [];
      client = new PlatformApiPipelineClient({
        platformApiUrl: 'http://platform-api:3000',
        _fetch: (async (_url: string, init?: RequestInit) => {
          seen.push({ init });
          return { ok: true, status: 200, async json() { return { runId: 'r1' }; }, async text() { return ''; } };
        }) as unknown as typeof fetch,
      });
      client.__seen = seen;
    });
    await client.trigger('p1', undefined, { documentId: 'audit-x' }, undefined, {
      onBehalfOf: { userId: 'connor', orgId: 'dev-org' },
    });
    const init = client.__seen[0].init as RequestInit;
    const parsed = JSON.parse(String(init.body));
    expect(parsed.onBehalfOf).toEqual({ userId: 'connor', orgId: 'dev-org' });
    const header = (init.headers as Record<string, string>)[SERVICE_AUTH_HEADER];
    const ok = verifyEnvelope(header, { secret: 'nfr72-secret', allowedServices: ['realtime-examples'], payload: parsed, ttlSec: 30, toleranceSec: 5 });
    expect(ok.ok).toBe(true);
    parsed.onBehalfOf.userId = 'frank';
    const forged = verifyEnvelope(header, { secret: 'nfr72-secret', allowedServices: ['realtime-examples'], payload: parsed, ttlSec: 30, toleranceSec: 5 });
    expect(forged.ok).toBe(false);
    delete process.env.SERVICE_AUTH_SECRET;
  });
});
