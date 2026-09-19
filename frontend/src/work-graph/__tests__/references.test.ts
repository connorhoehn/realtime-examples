import { describe, expect, it } from 'vitest';
import { createWorkReference, insertWorkReferenceIntoDraft } from '../references';

describe('work graph draft references', () => {
  it.each(['node', 'edge'] as const)('inserts an opaque %s reference without sending or copying a title', (kind) => {
    const reference = createWorkReference(
      { personId: 'owner', day: '2026-09-19', timezone: 'UTC' },
      { kind, id: `${kind}-opaque` },
      '2026-09-19T15:00:00.000Z',
    );
    const draft = insertWorkReferenceIntoDraft(
      { text: 'Please look at this', metadata: { mentions: [{ id: 'reader' }] } },
      reference,
    );

    expect(draft.text).toBe('Please look at this');
    expect(draft.metadata).toEqual({
      mentions: [{ id: 'reader' }],
      workReferences: [reference],
    });
    expect(JSON.stringify(draft)).not.toContain('title');
    expect(JSON.stringify(draft)).not.toContain('resourceId');
  });

  it('deduplicates the same target while keeping distinct node and edge references', () => {
    const scope = { personId: 'owner', day: '2026-09-19', timezone: 'UTC' };
    const node = createWorkReference(scope, { kind: 'node', id: 'same' });
    const edge = createWorkReference(scope, { kind: 'edge', id: 'same' });
    let draft = { text: '', metadata: {} };
    draft = insertWorkReferenceIntoDraft(draft, node);
    draft = insertWorkReferenceIntoDraft(draft, node);
    draft = insertWorkReferenceIntoDraft(draft, edge);
    expect(draft.metadata.workReferences).toEqual([node, edge]);
  });
});
