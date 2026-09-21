import type { AuthenticatedWorkEvent } from '@connorhoehn/realtime-modules/work-graph';

import { GatewayPipelineRunLedger } from '../../src/work-graph/pipelineRuns';
import {
  createDocumentReferenceResolver,
  GatewayWorkGraphSourceHooks,
  type GatewayWorkGraphIdentity,
} from '../../src/work-graph/sourceHooks';
import { mapPipeline } from '../../src/work-graph/sources/mapPipeline';

const identity: GatewayWorkGraphIdentity = {
  actorId: 'user-connor',
  organizationId: 'org-1',
  sourceSubject: 'user-connor',
};
const other: GatewayWorkGraphIdentity = {
  actorId: 'user-frank',
  organizationId: 'org-1',
  sourceSubject: 'user-frank',
};

function makeHooks(options: { identities?: Record<string, GatewayWorkGraphIdentity> } = {}) {
  const published: AuthenticatedWorkEvent[] = [];
  const failures: Array<{ transition: string; reason: string }> = [];
  const byClient = options.identities ?? { 'client-1': identity };
  const hooks = new GatewayWorkGraphSourceHooks({
    publisher: {
      credentialId: 'gateway-credential',
      publish: async (event: AuthenticatedWorkEvent) => { published.push(event); },
    } as never,
    identities: {
      resolveClient: async (clientId: string) => byClient[clientId] ?? null,
      resolveUser: async () => null,
    },
    now: () => new Date('2026-09-19T16:00:00.000Z'),
    onFailure: (failure) => failures.push({ transition: failure.transition, reason: failure.reason }),
  });
  return { hooks, published, failures };
}

/** Minimal stand-in for the gateway's PipelineService trigger + emit surface. */
function makePipelineService(runIds: string[]) {
  const remaining = [...runIds];
  const emitted: Array<{ channel: string; eventType: string }> = [];
  const service: any = {
    async _invokeTrigger(input: { pipelineId: string }) {
      // Deliberately awaits before returning, so an async-local identity that
      // does not survive the await chain would be lost here.
      await new Promise((resolve) => setImmediate(resolve));
      void input;
      return { runId: remaining.shift() };
    },
    async handleTrigger(_clientId: string, data: { pipelineId: string }) {
      return service._invokeTrigger({ pipelineId: data.pipelineId });
    },
    async emitEvent(channel: string, eventType: string) {
      emitted.push({ channel, eventType });
      return undefined;
    },
  };
  return { service, emitted };
}

describe('pipeline run lifecycle publishing', () => {
  it('attributes a run to the connection that triggered it, not to the event payload', async () => {
    const { hooks, published } = makeHooks();
    const { service } = makePipelineService(['run-1']);
    hooks.attachPipelineService(service);
    hooks.attachPipelineBridge(service);

    await service.handleTrigger('client-1', { pipelineId: 'pipeline-deck' });
    await service.emitEvent('pipeline:all', 'pipeline.run.started', { runId: 'run-1', attempt: 0, actorId: 'user-someone-else' });

    expect(published).toHaveLength(1);
    expect(published[0]).toMatchObject({
      source: 'pipeline',
      actor: { actorId: 'user-connor', organizationId: 'org-1' },
      payload: { kind: 'pipeline', lifecycle: 'started', pipelineId: 'pipeline-deck', runId: 'run-1', attempt: 0 },
    });
  });

  it('keeps two concurrent triggers on their own actors', async () => {
    const { hooks, published } = makeHooks({ identities: { 'client-1': identity, 'client-2': other } });
    const { service } = makePipelineService(['run-a', 'run-b']);
    hooks.attachPipelineService(service);
    hooks.attachPipelineBridge(service);

    await Promise.all([
      service.handleTrigger('client-1', { pipelineId: 'pipeline-deck' }),
      service.handleTrigger('client-2', { pipelineId: 'pipeline-coverage' }),
    ]);
    await service.emitEvent('pipeline:all', 'pipeline.run.started', { runId: 'run-a', attempt: 0 });
    await service.emitEvent('pipeline:all', 'pipeline.run.started', { runId: 'run-b', attempt: 0 });

    const actors = published.map((event) => event.actor.actorId);
    expect(new Set(actors).size).toBe(2);
    expect(actors).toContain('user-connor');
    expect(actors).toContain('user-frank');
  });

  it('publishes running through completed with the artifacts the run declared', async () => {
    const { hooks, published } = makeHooks();
    const { service } = makePipelineService(['run-1']);
    hooks.attachPipelineService(service);
    hooks.attachPipelineBridge(service);

    await service.handleTrigger('client-1', { pipelineId: 'pipeline-deck' });
    await service.emitEvent('pipeline:all', 'pipeline.run.started', { runId: 'run-1', attempt: 0 });
    await service.emitEvent('pipeline:all', 'pipeline.run.completed', {
      runId: 'run-1', attempt: 0, artifactIds: ['doc-sprint-review'],
    });

    expect(published.map((event) => (event.payload as { lifecycle: string }).lifecycle)).toEqual(['started', 'completed']);
    expect(published[1].payload).toMatchObject({ artifactIds: ['doc-sprint-review'] });
  });

  it('publishes a failed attempt', async () => {
    const { hooks, published } = makeHooks();
    const { service } = makePipelineService(['run-1']);
    hooks.attachPipelineService(service);
    hooks.attachPipelineBridge(service);

    await service.handleTrigger('client-1', { pipelineId: 'pipeline-deck' });
    await service.emitEvent('pipeline:all', 'pipeline.run.started', { runId: 'run-1', attempt: 1 });
    await service.emitEvent('pipeline:all', 'pipeline.run.failed', { runId: 'run-1', attempt: 1 });

    expect(published[1].payload).toMatchObject({ lifecycle: 'failed', attempt: 1 });
  });

  it('is idempotent across a redelivered transition and silent on other fan-out channels', async () => {
    const { hooks, published } = makeHooks();
    const { service } = makePipelineService(['run-1']);
    hooks.attachPipelineService(service);
    hooks.attachPipelineBridge(service);

    await service.handleTrigger('client-1', { pipelineId: 'pipeline-deck' });
    await service.emitEvent('pipeline:all', 'pipeline.run.started', { runId: 'run-1', attempt: 0 });
    await service.emitEvent('pipeline:all', 'pipeline.run.started', { runId: 'run-1', attempt: 0 });
    await service.emitEvent('pipeline:run:run-1', 'pipeline.run.started', { runId: 'run-1', attempt: 0 });

    expect(published).toHaveLength(1);
  });

  it('refuses to attribute a run this gateway did not start', async () => {
    const { hooks, published, failures } = makeHooks();
    const { service } = makePipelineService([]);
    hooks.attachPipelineBridge(service);

    await service.emitEvent('pipeline:all', 'pipeline.run.started', { runId: 'run-elsewhere', attempt: 0 });

    expect(published).toHaveLength(0);
    expect(failures).toEqual([{ transition: 'pipeline-run', reason: 'run-not-attributed' }]);
  });

  it('does not attribute a webhook trigger, which has no authenticated connection', async () => {
    const ledger = new GatewayPipelineRunLedger();
    expect(ledger.currentTriggerIdentity()).toBeUndefined();
    expect(ledger.get('run-1')).toBeUndefined();
  });

  it('maps only lifecycle records, never per-step progress', () => {
    const context = {
      actor: identity,
      producer: { serviceId: 'websocket-gateway', organizationId: 'org-1', credentialId: 'gateway-credential' },
      receivedAt: '2026-09-19T16:00:00.000Z',
    };
    expect(mapPipeline({ kind: 'run-token', runId: 'run-1', occurredAt: '2026-09-19T16:00:00.000Z' }, context))
      .toMatchObject({ supported: false, reason: 'progress-is-not-lifecycle' });
    expect(mapPipeline({
      kind: 'run-lifecycle',
      lifecycle: 'started',
      pipelineId: 'pipeline-deck',
      runId: 'run-1',
      attempt: 0,
      occurredAt: '2026-09-19T16:00:00.000Z',
      attributedSubject: other.sourceSubject,
      attributedActorId: other.actorId,
    }, context)).toMatchObject({ supported: false, reason: 'attribution-mismatch' });
  });
});

describe('document revision lineage', () => {
  it('names the run that produced a revision only when the run declared the document', async () => {
    const { hooks, published } = makeHooks();
    const { service } = makePipelineService(['run-1']);
    hooks.attachPipelineService(service);
    hooks.attachPipelineBridge(service);

    await service.handleTrigger('client-1', { pipelineId: 'pipeline-deck' });
    await service.emitEvent('pipeline:all', 'pipeline.run.started', {
      runId: 'run-1', attempt: 0, artifactIds: ['doc-sprint-review'],
    });

    await hooks.onDocumentRevisionSaved({
      documentId: 'doc-sprint-review',
      revisionId: 'rev-3',
      sourceSequence: 'update:rev-3',
      occurredAt: '2026-09-19T16:00:00.000Z',
      identity,
    } as never);
    await hooks.onDocumentRevisionSaved({
      documentId: 'doc-unrelated',
      revisionId: 'rev-9',
      sourceSequence: 'update:rev-9',
      occurredAt: '2026-09-19T16:00:00.000Z',
      identity,
    } as never);

    const documents = published.filter((event) => event.source === 'document');
    expect(documents[0].payload).toMatchObject({ documentId: 'doc-sprint-review', producedByRunId: 'run-1' });
    expect(documents[1].payload).not.toHaveProperty('producedByRunId');
  });
});

describe('conversation document reference resolver', () => {
  function resolverFor(documents: Record<string, { channel?: string | null }>, hooks: GatewayWorkGraphSourceHooks) {
    return createDocumentReferenceResolver({
      documents: { getDocument: async (id: string) => documents[id] ?? null },
      hooks,
    });
  }

  it('attaches a document edge when the gateway confirms the document lives in that conversation', async () => {
    const { hooks } = makeHooks();
    const resolve = resolverFor({ 'doc-sprint-review': { channel: 'chat:dm:a:b' } }, hooks);

    await expect(resolve({
      channel: 'chat:dm:a:b',
      metadata: { documentId: 'doc-sprint-review' },
    } as never)).resolves.toEqual({ source: 'document', resourceId: 'doc-sprint-review' });
  });

  it('attaches nothing for a document from another conversation or one the gateway does not have', async () => {
    const { hooks } = makeHooks();
    const resolve = resolverFor({ 'doc-elsewhere': { channel: 'room:private' } }, hooks);

    await expect(resolve({ channel: 'chat:dm:a:b', metadata: { documentId: 'doc-elsewhere' } } as never)).resolves.toBeUndefined();
    await expect(resolve({ channel: 'chat:dm:a:b', metadata: { documentId: 'doc-missing' } } as never)).resolves.toBeUndefined();
    await expect(resolve({ channel: 'chat:dm:a:b', metadata: {} } as never)).resolves.toBeUndefined();
  });

  it('versions the edge only with a revision this gateway published', async () => {
    const { hooks } = makeHooks();
    const resolve = resolverFor({ 'doc-sprint-review': { channel: 'chat:dm:a:b' } }, hooks);
    const message = {
      channel: 'chat:dm:a:b',
      metadata: { documentId: 'doc-sprint-review', revisionId: 'rev-2' },
    } as never;

    await expect(resolve(message)).resolves.toEqual({ source: 'document', resourceId: 'doc-sprint-review' });

    await hooks.onDocumentRevisionSaved({
      documentId: 'doc-sprint-review',
      revisionId: 'rev-2',
      sourceSequence: 'update:rev-2',
      occurredAt: '2026-09-19T16:00:00.000Z',
      identity,
    } as never);

    await expect(resolve(message)).resolves.toEqual({
      source: 'document',
      resourceId: 'doc-sprint-review',
      resourceVersion: 'rev-2',
    });
  });
});
