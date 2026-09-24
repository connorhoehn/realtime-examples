import { GatewayPipelineRunLedger, type RunLedgerKv } from '../../src/work-graph/pipelineRuns';
import type { GatewayWorkGraphIdentity } from '../../src/work-graph/sourceHooks';

const connor: GatewayWorkGraphIdentity = { actorId: 'user-connor', organizationId: 'org-1', sourceSubject: 'user-connor' };

/** One shared cache Redis, as the gateway replicas see it. */
function memoryKv(): RunLedgerKv & { data: Map<string, string | Set<string>>; ttls: Map<string, number> } {
  const data = new Map<string, string | Set<string>>();
  const ttls = new Map<string, number>();
  return {
    data,
    ttls,
    isReady: true,
    async get(key) { const v = data.get(key); return typeof v === 'string' ? v : null; },
    async set(key, value, options) { data.set(key, value); ttls.set(key, options.EX); return 'OK'; },
    async sAdd(key, member) { const set = (data.get(key) as Set<string>) ?? new Set<string>(); set.add(member); data.set(key, set); return 1; },
    async sMembers(key) { const v = data.get(key); return v instanceof Set ? [...v] : []; },
    async expire(key, seconds) { ttls.set(key, seconds); return 1; },
  };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('shared work-graph run ledger (NFR #14)', () => {
  it('a run triggered on replica A is known on replica B and after A restarts', async () => {
    const kv = memoryKv();
    const a = new GatewayPipelineRunLedger();
    const b = new GatewayPipelineRunLedger();
    a.attachShared(kv);
    b.attachShared(kv);

    a.register('audit-rollup-probe', 'run-1', connor);
    await flush();
    expect(kv.ttls.get('workgraph:runledger:run-1')).toBe(6 * 3600);

    await expect(a.observeRunEvent('run-1')).resolves.toBe('local');
    await expect(b.observeRunEvent('run-1')).resolves.toBe('shared');
    expect((await b.resolve('run-1'))?.identity.actorId).toBe('user-connor');

    const restarted = new GatewayPipelineRunLedger();
    restarted.attachShared(kv);
    await expect(restarted.observeRunEvent('run-1')).resolves.toBe('shared');
    await expect(restarted.observeRunEvent('run-unknown')).resolves.toBe('none');
    expect(restarted.stats).toEqual({ local: 0, shared: 1, none: 1 });
  });

  it('credits a declared output on any replica, but only to a run some replica registered', async () => {
    const kv = memoryKv();
    const a = new GatewayPipelineRunLedger();
    const b = new GatewayPipelineRunLedger();
    a.attachShared(kv);
    b.attachShared(kv);

    // The declaration reaches B before A has registered the run (start races the trigger reply).
    b.declareArtifacts('run-1', ['doc-sprint-review']);
    b.declareArtifacts('run-webhook', ['doc-other']);
    await flush();
    a.register('pipeline-deck', 'run-1', connor);
    await flush();

    expect((await b.resolveRunForArtifact('doc-sprint-review'))?.runId).toBe('run-1');
    const restarted = new GatewayPipelineRunLedger();
    restarted.attachShared(kv);
    expect((await restarted.resolveRunForArtifact('doc-sprint-review'))?.runId).toBe('run-1');
    // Nobody triggered run-webhook through an authenticated connection.
    expect(await restarted.resolveRunForArtifact('doc-other')).toBeUndefined();
  });

  it('without a shared store it stays per replica (the old behaviour)', async () => {
    const a = new GatewayPipelineRunLedger();
    const b = new GatewayPipelineRunLedger();
    a.register('audit-rollup-probe', 'run-1', connor);
    await expect(b.observeRunEvent('run-1')).resolves.toBe('none');
    expect(await b.resolveRunForArtifact('doc-x')).toBeUndefined();
  });
});
