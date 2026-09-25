import { describe, expect, it } from 'vitest';
import { indicatorFromRows } from '../useDocumentCallIndicators';

const row = (over: Record<string, unknown>) => ({
  sessionId: 's1', lobbyName: 'auth', documentId: 'auth', kind: 'document-review', title: 'Auth architecture review',
  documentIds: ['auth'], hostUserId: 'connor', media: 'video', createdBy: 'connor', createdAt: 1, participantCount: 3, ...over,
});

describe('indicatorFromRows', () => {
  it('takes the live document call with people in it', () => {
    expect(indicatorFromRows([row({})])).toEqual({ callId: 's1', title: 'Auth architecture review', participantCount: 3 });
  });
  it('skips ended, empty and other kinds', () => {
    expect(indicatorFromRows([row({ endedAt: 5 }), row({ sessionId: 's2', participantCount: 0 }), row({ sessionId: 's3', kind: 'room' })])).toBeNull();
  });
  it('prefers the busiest call', () => {
    expect(indicatorFromRows([row({ participantCount: 1 }), row({ sessionId: 's2', participantCount: 4 })])?.callId).toBe('s2');
  });
});
