import { mapDocument } from '../../src/work-graph/sources/mapDocument';
import { mapConversation } from '../../src/work-graph/sources/mapConversation';

const context = {
  actor: { actorId: 'actor-1', organizationId: 'org-1', sourceSubject: 'subject-1' },
  producer: { serviceId: 'gateway', organizationId: 'org-1', credentialId: 'credential-1' },
  receivedAt: '2026-09-19T15:00:01.000Z',
};

describe('mapDocument', () => {
  it('maps an attributed save and explicit producing run without its body', () => {
    const result = mapDocument({ kind: 'revision-saved', documentId: 'doc-1', revisionId: 'rev-2', occurredAt: '2026-09-19T15:00:00.000Z', attributedSubject: 'subject-1', attributedActorId: 'actor-1', producedByRunId: 'run-1', body: 'private' }, context);
    expect(result.supported).toBe(true);
    expect(JSON.stringify(result)).not.toContain('private');
    if (result.supported) expect(result.event.payload).toMatchObject({ lifecycle: 'revision-saved', producedByRunId: 'run-1' });
  });
  it('deduplicates repeated saves and maps deletion', () => {
    const input = { kind: 'revision-saved' as const, documentId: 'doc-1', revisionId: 'rev-2', sequence: '12', occurredAt: '2026-09-19T15:00:00.000Z', attributedSubject: 'subject-1', attributedActorId: 'actor-1' };
    expect(mapDocument(input, context)).toEqual(mapDocument(input, context));
    const deleted = mapDocument({ ...input, kind: 'document-deleted' }, context);
    expect(deleted.supported && deleted.event.payload.lifecycle).toBe('deleted');
  });
  it('never invents an edit from open/view or absent attribution', () => {
    expect(mapDocument({ kind: 'document-opened', documentId: 'doc-1', occurredAt: '2026-09-19T15:00:00.000Z' }, context)).toMatchObject({ supported: false, reason: 'open-is-not-edit' });
    expect(mapDocument({ kind: 'revision-saved', documentId: 'doc-1', revisionId: 'rev-2', occurredAt: '2026-09-19T15:00:00.000Z' }, context)).toMatchObject({ supported: false, reason: 'missing-attribution' });
  });
});

describe('mapConversation', () => {
  it.each(['dm', 'channel'] as const)('maps an authenticated %s contribution without content', (conversationKind) => {
    const result = mapConversation({ kind: 'message-persisted', messageId: 'm-1', conversationId: 'c-1', conversationKind, occurredAt: '2026-09-19T15:00:00.000Z', contributorSubject: 'subject-1', membershipVerified: true, content: 'private text', relatedResource: { source: 'document', resourceId: 'doc-1' } }, context);
    expect(result.supported).toBe(true);
    expect(JSON.stringify(result)).not.toContain('private text');
    if (result.supported) expect(result.event.payload.explicitRelatedResource).toEqual({ source: 'document', resourceId: 'doc-1' });
  });
  it('maps membership changes but rejects duplicates consistently and unauthenticated actors', () => {
    const record = { kind: 'membership-added' as const, mutationId: 'mut-1', conversationId: 'c-1', conversationKind: 'channel' as const, occurredAt: '2026-09-19T15:00:00.000Z', actorSubject: 'subject-1', membershipVerified: true };
    expect(mapConversation(record, context)).toEqual(mapConversation(record, context));
    expect(mapConversation({ ...record, actorSubject: 'other' }, context)).toMatchObject({ supported: false, reason: 'actor-mismatch' });
  });
  it('does not attribute reads, presence, or unverified membership', () => {
    expect(mapConversation({ kind: 'message-read', conversationId: 'c-1', occurredAt: '2026-09-19T15:00:00.000Z' }, context)).toMatchObject({ supported: false, reason: 'read-or-presence-is-not-contribution' });
    expect(mapConversation({ kind: 'membership-removed', mutationId: 'mut-2', conversationId: 'c-1', conversationKind: 'channel', occurredAt: '2026-09-19T15:00:00.000Z', actorSubject: 'subject-1', membershipVerified: false }, context)).toMatchObject({ supported: false, reason: 'membership-unverified' });
  });
});
