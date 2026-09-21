export interface AuthenticatedPipelineContext {
  actor: { actorId: string; organizationId: string; sourceSubject: string };
  producer: { serviceId: string; organizationId: string; credentialId: string };
  receivedAt: string;
}

export type PipelineRunLifecycle = 'started' | 'waiting' | 'completed' | 'failed' | 'cancelled';

export type PipelineSourceRecord =
  | {
    kind: 'run-lifecycle';
    lifecycle: PipelineRunLifecycle;
    pipelineId: string;
    runId: string;
    attempt: number;
    occurredAt: string;
    /** Server-observed actor who triggered the run, from the trigger call. */
    attributedSubject: string;
    attributedActorId: string;
    /**
     * Resources the run itself declared it produced. Never inferred from a
     * document that merely changed while the run happened to be open.
     */
    artifactIds?: string[];
    safeLabel?: string;
    sequence?: string;
  }
  | { kind: 'run-progress' | 'run-token'; runId: string; occurredAt: string };

export interface PipelineWorkEvent {
  schemaVersion: 1;
  eventId: string;
  idempotencyKey: string;
  source: 'pipeline';
  sourceSequence?: string;
  occurredAt: string;
  receivedAt: string;
  actor: AuthenticatedPipelineContext['actor'];
  producer: AuthenticatedPipelineContext['producer'];
  resource: { source: 'pipeline'; resourceId: string; resourceVersion: string };
  payload: {
    kind: 'pipeline';
    lifecycle: PipelineRunLifecycle;
    pipelineId: string;
    runId: string;
    attempt: number;
    artifactIds?: string[];
    safeLabel?: string;
  };
}

export type PipelineMapResult =
  | { supported: true; event: PipelineWorkEvent }
  | {
    supported: false;
    unsupported: true;
    partial: true;
    reason:
    | 'progress-is-not-lifecycle'
    | 'missing-identity-context'
    | 'missing-resource'
    | 'missing-attribution'
    | 'attribution-mismatch'
    | 'invalid-attempt'
    | 'invalid-artifacts'
    | 'invalid-timestamp';
  };

const text = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const timestamp = (value: unknown): value is string => text(value) && Number.isFinite(Date.parse(value));
const unsupported = (reason: Exclude<PipelineMapResult, { supported: true }>['reason']): PipelineMapResult =>
  ({ supported: false, unsupported: true, partial: true, reason });

/**
 * Maps a gateway-observed pipeline run transition onto the shared source
 * contract. Only run lifecycle is mapped: token and progress traffic is
 * per-step chatter, not a change in what the run is.
 */
export function mapPipeline(record: PipelineSourceRecord, context: AuthenticatedPipelineContext): PipelineMapResult {
  if (record.kind !== 'run-lifecycle') return unsupported('progress-is-not-lifecycle');
  const identity = [
    context.actor.actorId, context.actor.organizationId, context.actor.sourceSubject,
    context.producer.serviceId, context.producer.organizationId, context.producer.credentialId,
  ].every(text);
  if (!identity || context.actor.organizationId !== context.producer.organizationId || !timestamp(context.receivedAt)) {
    return unsupported('missing-identity-context');
  }
  if (!text(record.pipelineId) || !text(record.runId)) return unsupported('missing-resource');
  if (!text(record.attributedSubject) || !text(record.attributedActorId)) return unsupported('missing-attribution');
  if (record.attributedSubject !== context.actor.sourceSubject || record.attributedActorId !== context.actor.actorId) {
    return unsupported('attribution-mismatch');
  }
  if (!Number.isSafeInteger(record.attempt) || record.attempt < 0) return unsupported('invalid-attempt');
  if (record.artifactIds !== undefined
    && (!Array.isArray(record.artifactIds)
      || !record.artifactIds.every(text)
      || new Set(record.artifactIds).size !== record.artifactIds.length)) {
    return unsupported('invalid-artifacts');
  }
  if (!timestamp(record.occurredAt)) return unsupported('invalid-timestamp');
  // Attempt and lifecycle together are the idempotency boundary: a retried
  // delivery of the same transition collapses, a genuine retry of the run
  // does not.
  const sourceSequence = text(record.sequence) ? record.sequence : `${record.runId}:${record.attempt}:${record.lifecycle}`;
  const eventId = `pipeline:${record.pipelineId}:${sourceSequence}`;
  return {
    supported: true,
    event: {
      schemaVersion: 1,
      eventId,
      idempotencyKey: eventId,
      source: 'pipeline',
      sourceSequence,
      occurredAt: record.occurredAt,
      receivedAt: context.receivedAt,
      actor: context.actor,
      producer: context.producer,
      resource: { source: 'pipeline', resourceId: record.runId, resourceVersion: String(record.attempt) },
      payload: {
        kind: 'pipeline',
        lifecycle: record.lifecycle,
        pipelineId: record.pipelineId,
        runId: record.runId,
        attempt: record.attempt,
        ...(record.artifactIds && record.artifactIds.length > 0 ? { artifactIds: record.artifactIds } : {}),
        ...(text(record.safeLabel) ? { safeLabel: record.safeLabel } : {}),
      },
    },
  };
}
