// NFR #161: the documents a run declared reach the gateway on platform-api's
// bus events (`artifactIds` on pipeline.step.completed / pipeline.run.completed),
// and credit the revision the run wrote — whether it was saved after the
// declaration or, the usual order, before it.

import type { AuthenticatedWorkEvent } from '@connorhoehn/realtime-modules/work-graph';

import { GatewayWorkGraphSourceHooks, type GatewayWorkGraphIdentity } from '../../src/work-graph/sourceHooks';

const identity: GatewayWorkGraphIdentity = { actorId: 'user-connor', organizationId: 'org-1', sourceSubject: 'user-connor' };

function setup() {
  const published: AuthenticatedWorkEvent[] = [];
  const hooks = new GatewayWorkGraphSourceHooks({
    publisher: { credentialId: 'gateway-credential', publish: async (event: AuthenticatedWorkEvent) => { published.push(event); } } as never,
    identities: { resolveClient: async (clientId: string) => (clientId === 'client-1' ? identity : null), resolveUser: async () => null },
  });
  const runIds = ['run-1'];
  const service: any = {
    async _invokeTrigger() { return { runId: runIds.shift() }; },
    async handleTrigger(_clientId: string, data: { pipelineId: string }) { return service._invokeTrigger({ pipelineId: data.pipelineId }); },
    async emitEvent() { return undefined; },
  };
  hooks.attachPipelineService(service);
  hooks.attachPipelineBridge(service);
  const revision = (documentId: string, revisionId: string) => hooks.onDocumentRevisionSaved({
    documentId, revisionId, sourceSequence: `update:${revisionId}`, occurredAt: new Date().toISOString(), identity,
  });
  const producedBy = () => published.map((event) => (event.payload as { producedByRunId?: string }).producedByRunId ?? null);
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  return { hooks, service, published, revision, producedBy, settle };
}

describe('revision lineage from the platform bus (NFR #161)', () => {
  it('a step\'s completed event declares its document; a later revision names the run', async () => {
    const { service, revision, producedBy, settle } = setup();
    await service.handleTrigger('client-1', { pipelineId: 'agenda' });
    await service.emitEvent('pipeline:all', 'pipeline.step.completed', { runId: 'run-1', stepId: 'write', artifactIds: ['doc-a'] });
    await settle();
    await revision('doc-a', 'rev-1');
    expect(producedBy()).toEqual(['run-1']);
  });

  it('credits a revision saved during the run before the declaration arrived, once', async () => {
    const { service, published, revision, producedBy, settle } = setup();
    await service.handleTrigger('client-1', { pipelineId: 'agenda' });
    await revision('doc-a', 'rev-1');
    expect(producedBy()).toEqual([null]);

    await service.emitEvent('pipeline:all', 'pipeline.step.completed', { runId: 'run-1', stepId: 'write', artifactIds: ['doc-a'] });
    await settle();
    await service.emitEvent('pipeline:all', 'pipeline.run.completed', { runId: 'run-1', artifactIds: ['doc-a'] });
    await settle();

    expect(producedBy()).toEqual([null, 'run-1']);
    // Same document and revision, its own idempotency key.
    expect(published[1].resource).toEqual(published[0].resource);
    expect(published[1].idempotencyKey).not.toBe(published[0].idempotencyKey);
  });

  it('credits nothing for a run no replica registered, or a step with no declaration', async () => {
    const { service, revision, producedBy, settle } = setup();
    await revision('doc-a', 'rev-1');
    await service.emitEvent('pipeline:all', 'pipeline.step.completed', { runId: 'run-unknown', stepId: 's', artifactIds: ['doc-a'] });
    await service.emitEvent('pipeline:all', 'pipeline.step.completed', { runId: 'run-unknown', stepId: 's' });
    await settle();
    await revision('doc-a', 'rev-2');
    expect(producedBy()).toEqual([null, null]);
  });
});
