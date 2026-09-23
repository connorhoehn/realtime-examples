import { DdbMetadataStore } from '../src/realtime-fanout/crdt/adapters/DdbMetadataStore';

// A presentation row holds its head revision inline, so the documents table
// outgrows one 1 MB Scan page at ~40 rows. Live 2026-09-23 the list stopped at
// page 1 (40 of 47) and the owner of a new deck lost its editor.
function row(id: string, updatedAt: string) {
  return {
    documentId: { S: id }, title: { S: id }, type: { S: 'presentation' },
    createdBy: { S: 'dev-frank' }, createdAt: { S: updatedAt }, updatedAt: { S: updatedAt },
  };
}

describe('DdbMetadataStore.listDocuments', () => {
  it('reads every Scan page, not just the first', async () => {
    const send = jest.fn()
      .mockResolvedValueOnce({ Items: [row('a', '2026-09-23T08:00:00Z')], LastEvaluatedKey: { documentId: { S: 'a' } } })
      .mockResolvedValueOnce({ Items: [row('b', '2026-09-23T09:00:00Z')] });
    const store = new DdbMetadataStore({ ddbClient: { send }, tableName: 't' } as any);
    const docs = await store.listDocuments();
    expect(docs.map((d) => d.documentId)).toEqual(['b', 'a']);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1][0].input.ExclusiveStartKey).toEqual({ documentId: { S: 'a' } });
    expect(send.mock.calls[0][0].input.ExclusiveStartKey).toBeUndefined();
  });

  it('projects only the listed metadata, never the deck bodies', async () => {
    const send = jest.fn().mockResolvedValueOnce({ Items: [] });
    const store = new DdbMetadataStore({ ddbClient: { send }, tableName: 't' } as any);
    await store.listDocuments({ ownerId: 'dev-frank' });
    const input = send.mock.calls[0][0].input;
    const projected = Object.values(input.ExpressionAttributeNames as Record<string, string>);
    expect(projected).toEqual(expect.arrayContaining(['documentId', 'title', 'type', 'createdBy', 'updatedAt', 'parentId']));
    expect(projected).not.toContain('revisions');
    expect(input.ProjectionExpression.split(', ').sort()).toEqual(Object.keys(input.ExpressionAttributeNames).sort());
  });
});
