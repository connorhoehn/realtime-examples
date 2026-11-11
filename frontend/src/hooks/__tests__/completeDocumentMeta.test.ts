import { describe, expect, it } from 'vitest';
import { completeDocumentMeta } from '../useCollaborativeDoc';
import type { DocumentMeta } from '../../types/document';

describe('completeDocumentMeta', () => {
  it('keeps "no meta yet" as null', () => {
    expect(completeDocumentMeta('doc-1', null)).toBeNull();
  });

  it('gives a meta map holding only call bookkeeping a title and the other required fields', () => {
    const partial = { activeCallSessionId: 'sess-1' } as unknown as DocumentMeta;
    const meta = completeDocumentMeta('doc-1', partial);
    expect(meta).toMatchObject({ id: 'doc-1', title: '', status: 'draft', activeCallSessionId: 'sess-1' });
    expect(() => meta!.title.trim()).not.toThrow();
  });

  it('leaves the fields that are present alone', () => {
    const full: DocumentMeta = {
      id: 'doc-2', title: 'Plan', sourceType: 'meeting', sourceId: 's', createdBy: 'u', createdAt: 't',
      aiModel: 'm', status: 'review', activeCallSessionId: 'x',
    };
    expect(completeDocumentMeta('doc-1', full)).toEqual(full);
  });
});
