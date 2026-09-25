import { DdbMetadataStore } from '../src/realtime-fanout/crdt/adapters/DdbMetadataStore';

// Who a document is shared with (`editors`, user ids) reaches readers on the
// documentList frame — "Document collaborators" in the document-call start
// panel (docs/design/document-calls mockup 01) — and survives the whole-row
// PutItem every metadata update does. Before, a rename wrote the row back
// without `editors` and un-shared the document.
const base = {
  documentId: { S: 'doc-auth' }, title: { S: 'Auth architecture' }, type: { S: 'custom' },
  createdBy: { S: 'dev-connor' }, createdAt: { S: '2026-09-24T08:00:00Z' }, updatedAt: { S: '2026-09-24T09:00:00Z' },
};

describe('DdbMetadataStore editors', () => {
  it('lists editors (list-of-strings or string-set rows) and projects the attribute', async () => {
    const send = jest.fn().mockResolvedValueOnce({ Items: [
      { ...base, editors: { L: [{ S: 'dev-alice' }, { S: 'dev-frank' }] } },
      { ...base, documentId: { S: 'doc-2' }, editors: { SS: ['dev-bob'] } },
      { ...base, documentId: { S: 'doc-3' } },
    ] });
    const store = new DdbMetadataStore({ ddbClient: { send }, tableName: 't' } as any);
    const docs = await store.listDocuments();
    const by = Object.fromEntries(docs.map((d: any) => [d.documentId, d.editors]));
    expect(by).toEqual({ 'doc-auth': ['dev-alice', 'dev-frank'], 'doc-2': ['dev-bob'], 'doc-3': undefined });
    expect(Object.values(send.mock.calls[0][0].input.ExpressionAttributeNames)).toContain('editors');
  });

  it('writes editors back on a whole-row put, and nothing when there are none', async () => {
    const send = jest.fn().mockResolvedValue({});
    const store = new DdbMetadataStore({ ddbClient: { send }, tableName: 't' } as any);
    const meta = { documentId: 'doc-auth', title: 'Renamed', createdAt: 1, updatedAt: 2 };
    await store.putDocument({ ...meta, editors: ['dev-alice', ''] } as any);
    await store.putDocument(meta as any);
    expect(send.mock.calls[0][0].input.Item.editors).toEqual({ L: [{ S: 'dev-alice' }] });
    expect(send.mock.calls[1][0].input.Item).not.toHaveProperty('editors');
  });
});
