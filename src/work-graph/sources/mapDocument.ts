export interface AuthenticatedDocumentContext {
  actor: { actorId: string; organizationId: string; sourceSubject: string };
  producer: { serviceId: string; organizationId: string; credentialId: string };
  receivedAt: string;
}

export type DocumentSourceRecord =
  | { kind: 'revision-saved'; documentId: string; revisionId: string; occurredAt: string; attributedSubject?: string; attributedActorId?: string; producedByRunId?: string; safeLabel?: string; sequence?: string; body?: unknown }
  | { kind: 'document-deleted'; documentId: string; revisionId: string; occurredAt: string; attributedSubject?: string; attributedActorId?: string; safeLabel?: string; sequence?: string; body?: unknown }
  | { kind: 'document-opened' | 'document-viewed'; documentId: string; occurredAt: string };

export interface DocumentWorkEvent {
  schemaVersion: 1;
  eventId: string;
  idempotencyKey: string;
  source: 'document';
  sourceSequence?: string;
  occurredAt: string;
  receivedAt: string;
  actor: AuthenticatedDocumentContext['actor'];
  producer: AuthenticatedDocumentContext['producer'];
  resource: { source: 'document'; resourceId: string; resourceVersion: string };
  payload: { kind: 'document'; lifecycle: 'revision-saved' | 'deleted'; documentId: string; revisionId: string; attributedActorId: string; producedByRunId?: string; safeLabel?: string };
}

export type DocumentMapResult =
  | { supported: true; event: DocumentWorkEvent }
  | { supported: false; unsupported: true; partial: true; reason: 'open-is-not-edit' | 'missing-identity-context' | 'missing-resource' | 'missing-attribution' | 'attribution-mismatch' | 'invalid-timestamp' };

const text = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const timestamp = (value: unknown): value is string => text(value) && Number.isFinite(Date.parse(value));
const unsupported = (reason: Exclude<DocumentMapResult, { supported: true }>['reason']): DocumentMapResult => ({ supported: false, unsupported: true, partial: true, reason });

export function mapDocument(record: DocumentSourceRecord, context: AuthenticatedDocumentContext): DocumentMapResult {
  if (!('revisionId' in record)) return unsupported('open-is-not-edit');
  const identity = [context.actor.actorId, context.actor.organizationId, context.actor.sourceSubject, context.producer.serviceId, context.producer.organizationId, context.producer.credentialId].every(text);
  if (!identity || context.actor.organizationId !== context.producer.organizationId || !timestamp(context.receivedAt)) return unsupported('missing-identity-context');
  if (!text(record.documentId) || !text(record.revisionId)) return unsupported('missing-resource');
  if (!text(record.attributedSubject) || !text(record.attributedActorId)) return unsupported('missing-attribution');
  if (record.attributedSubject !== context.actor.sourceSubject || record.attributedActorId !== context.actor.actorId) return unsupported('attribution-mismatch');
  if (!timestamp(record.occurredAt)) return unsupported('invalid-timestamp');
  const lifecycle = record.kind === 'revision-saved' ? 'revision-saved' : 'deleted';
  const sourceSequence = text(record.sequence) ? record.sequence : `${record.revisionId}:${lifecycle}`;
  const eventId = `document:${record.documentId}:${sourceSequence}`;
  return { supported: true, event: {
    schemaVersion: 1, eventId, idempotencyKey: eventId, source: 'document', sourceSequence,
    occurredAt: record.occurredAt, receivedAt: context.receivedAt, actor: context.actor, producer: context.producer,
    resource: { source: 'document', resourceId: record.documentId, resourceVersion: record.revisionId },
    payload: {
      kind: 'document', lifecycle, documentId: record.documentId, revisionId: record.revisionId,
      attributedActorId: record.attributedActorId,
      ...(record.kind === 'revision-saved' && text(record.producedByRunId) ? { producedByRunId: record.producedByRunId } : {}),
      ...(text(record.safeLabel) ? { safeLabel: record.safeLabel } : {}),
    },
  } };
}
