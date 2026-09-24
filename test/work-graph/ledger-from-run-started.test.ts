// NFR #163: runs started over platform HTTP (deck-revise, `/deck`) are
// registered from platform-api's `pipeline:run:started`, not only from this
// gateway's own WS trigger, so the ledger, the shared record and the lineage
// credit know them on every replica.

import type { AuthenticatedWorkEvent } from '@connorhoehn/realtime-modules/work-graph';

import { GatewayPipelineRunLedger } from '../../src/work-graph/pipelineRuns';
import { GatewayWorkGraphSourceHooks, type GatewayWorkGraphIdentity } from '../../src/work-graph/sourceHooks';

const frank: GatewayWorkGraphIdentity = { actorId: 'user-frank', organizationId: 'org-1', sourceSubject: 'user-frank' };

function fakeKv() {
  const values = new Map<string, string>();
  const sets = new Map<string, Set<string>>();
  return {
    values,
    isReady: true,
    async get(key: string) { return values.get(key) ?? null; },
    async set(key: string, value: string) { values.set(key, value); return 'OK'; },
    async sAdd(key: string, member: string) { (sets.get(key) ?? sets.set(key, new Set()).get(key)!).add(member); return 1; },
    async sMembers(key: string) { return [...(sets.get(key) ?? [])]; },
    async expire() { return 1; },
  };
}

function replica(kv: ReturnType<typeof fakeKv>) {
  const published: AuthenticatedWorkEvent[] = [];
  const pipelineRuns = new GatewayPipelineRunLedger();
  pipelineRuns.attachShared(kv);
  const hooks = new GatewayWorkGraphSourceHooks({
    publisher: { credentialId: 'gateway-credential', publish: async (event: AuthenticatedWorkEvent) => { published.push(event); } } as never,
    identities: { resolveClient: async () => null, resolveUser: async (userId: string) => (userId === 'user-frank' ? frank : null) },
    pipelineRuns,
  } as never);
  const service: any = { async emitEvent() { return undefined; } };
  hooks.attachPipelineBridge(service);
  const producedBy = () => published.map((event) => (event.payload as { producedByRunId?: string }).producedByRunId ?? null);
  return { hooks, service, pipelineRuns, published, producedBy };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));
const started = (runId: string, userId?: string) => ({
  runId, pipelineId: 'deck-revise', at: new Date(Date.now() - 1_000).toISOString(),
  triggeredBy: { ...(userId ? { userId } : {}), triggerType: 'manual', payload: { documentId: 'deck-1' } },
});

describe('run ledger from the platform run-started event (NFR #163)', () => {
  it('registers an HTTP-started run on every replica with its requester and start time', async () => {
    const kv = fakeKv();
    const a = replica(kv);
    const b = replica(kv);
    const event = started('run-http', 'user-frank');
    await a.service.emitEvent('pipeline:all', 'pipeline.run.started', event);
    await b.service.emitEvent('pipeline:all', 'pipeline.run.started', event);
    await settle();
    for (const r of [a, b]) {
      const run = r.pipelineRuns.get('run-http');
      expect(run?.identity).toEqual(frank);
      expect(run?.pipelineId).toBe('deck-revise');
      expect(run?.startedAt).toBe(Date.parse(event.at));
    }
    expect(JSON.parse(kv.values.get('workgraph:runledger:run-http')!).identity).toEqual(frank);
    expect(await a.pipelineRuns.observeRunEvent('run-http')).toBe('local');
  });

  it('credits the run for a revision of a document it declared', async () => {
    const kv = fakeKv();
    const a = replica(kv);
    await a.service.emitEvent('pipeline:all', 'pipeline.run.started', started('run-http', 'user-frank'));
    await settle();
    await a.hooks.onDocumentRevisionSaved({
      documentId: 'doc-a', revisionId: 'rev-1', sourceSequence: 'update:rev-1', occurredAt: new Date().toISOString(), identity: frank,
    });
    await a.service.emitEvent('pipeline:all', 'pipeline.step.completed', { runId: 'run-http', stepId: 'write', artifactIds: ['doc-a'] });
    await settle();
    expect(a.producedBy()).toEqual([null, 'run-http']);
  });

  it('leaves a run with no person, or an unknown person, unregistered', async () => {
    const kv = fakeKv();
    const a = replica(kv);
    await a.service.emitEvent('pipeline:all', 'pipeline.run.started', started('run-schedule'));
    await a.service.emitEvent('pipeline:all', 'pipeline.run.started', started('run-stranger', 'user-mallory'));
    await settle();
    expect(a.pipelineRuns.get('run-schedule')).toBeUndefined();
    expect(a.pipelineRuns.get('run-stranger')).toBeUndefined();
    expect(kv.values.size).toBe(0);
  });
});
