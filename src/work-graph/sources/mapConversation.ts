export interface AuthenticatedConversationContext {
  actor: { actorId: string; organizationId: string; sourceSubject: string };
  producer: { serviceId: string; organizationId: string; credentialId: string };
  receivedAt: string;
}

export interface ConversationRelatedResource { source: 'cloud-compute' | 'local-compute' | 'document' | 'pipeline' | 'meeting'; resourceId: string; resourceVersion?: string }
export type ConversationSourceRecord =
  | { kind: 'message-persisted'; messageId: string; conversationId: string; conversationKind: 'dm' | 'channel'; occurredAt: string; contributorSubject: string; membershipVerified: boolean; safeLabel?: string; relatedResource?: ConversationRelatedResource; content?: unknown }
  | { kind: 'membership-added' | 'membership-removed'; mutationId: string; conversationId: string; conversationKind: 'dm' | 'channel'; occurredAt: string; actorSubject: string; membershipVerified: boolean; safeLabel?: string }
  | { kind: 'message-read' | 'presence'; conversationId: string; occurredAt: string };

export interface ConversationWorkEvent {
  schemaVersion: 1; eventId: string; idempotencyKey: string; source: 'conversation'; occurredAt: string; receivedAt: string;
  actor: AuthenticatedConversationContext['actor']; producer: AuthenticatedConversationContext['producer'];
  resource: { source: 'conversation'; resourceId: string; resourceVersion: string };
  payload: { kind: 'conversation'; lifecycle: 'contributed' | 'membership-added' | 'membership-removed'; conversationId: string; conversationKind: 'dm' | 'channel'; explicitRelatedResource?: ConversationRelatedResource; safeLabel?: string };
}
export type ConversationMapResult =
  | { supported: true; event: ConversationWorkEvent }
  | { supported: false; unsupported: true; partial: true; reason: 'read-or-presence-is-not-contribution' | 'missing-identity-context' | 'missing-resource' | 'membership-unverified' | 'actor-mismatch' | 'invalid-timestamp' | 'invalid-related-resource' };

const text = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const timestamp = (value: unknown): value is string => text(value) && Number.isFinite(Date.parse(value));
const unsupported = (reason: Exclude<ConversationMapResult, { supported: true }>['reason']): ConversationMapResult => ({ supported: false, unsupported: true, partial: true, reason });

export function mapConversation(record: ConversationSourceRecord, context: AuthenticatedConversationContext): ConversationMapResult {
  if (!('membershipVerified' in record)) return unsupported('read-or-presence-is-not-contribution');
  const identity = [context.actor.actorId, context.actor.organizationId, context.actor.sourceSubject, context.producer.serviceId, context.producer.organizationId, context.producer.credentialId].every(text);
  if (!identity || context.actor.organizationId !== context.producer.organizationId || !timestamp(context.receivedAt)) return unsupported('missing-identity-context');
  const sourceId = record.kind === 'message-persisted' ? record.messageId : record.mutationId;
  if (!text(record.conversationId) || !text(sourceId)) return unsupported('missing-resource');
  if (!record.membershipVerified) return unsupported('membership-unverified');
  const sourceSubject = record.kind === 'message-persisted' ? record.contributorSubject : record.actorSubject;
  if (!text(sourceSubject) || sourceSubject !== context.actor.sourceSubject) return unsupported('actor-mismatch');
  if (!timestamp(record.occurredAt)) return unsupported('invalid-timestamp');
  if (record.kind === 'message-persisted' && record.relatedResource && !text(record.relatedResource.resourceId)) return unsupported('invalid-related-resource');
  const lifecycle = record.kind === 'message-persisted' ? 'contributed' : record.kind;
  const eventId = `conversation:${record.conversationId}:${sourceId}`;
  return { supported: true, event: {
    schemaVersion: 1, eventId, idempotencyKey: eventId, source: 'conversation', occurredAt: record.occurredAt, receivedAt: context.receivedAt,
    actor: context.actor, producer: context.producer,
    resource: { source: 'conversation', resourceId: record.conversationId, resourceVersion: sourceId },
    payload: {
      kind: 'conversation', lifecycle, conversationId: record.conversationId, conversationKind: record.conversationKind,
      ...(record.kind === 'message-persisted' && record.relatedResource ? { explicitRelatedResource: record.relatedResource } : {}),
      ...(text(record.safeLabel) ? { safeLabel: record.safeLabel } : {}),
    },
  } };
}
