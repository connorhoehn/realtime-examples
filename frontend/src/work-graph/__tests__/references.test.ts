import { describe, expect, it } from 'vitest';
import { createWorkReference, formatWorkReferenceLabel, insertWorkReferenceIntoDraft, workReferenceChipId, workReferenceLabels } from '../references';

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

describe('what a draft chip says', () => {
  const detail = {
    artifact: {
      revisions: [
        {
          id: 'v2',
          label: 'v2',
          anchorId: 'slide-1',
          anchorLabel: 'Sprint review',
          slides: [
            { id: 'slide-1', index: 1, title: 'Sprint review' },
            { id: 'slide-4', index: 4, title: 'Release readiness' },
          ],
        },
      ],
    },
  } as unknown as Parameters<typeof workReferenceLabels>[2];

  it('counts the slide the way the pane does, rather than titling it', () => {
    expect(formatWorkReferenceLabel(workReferenceLabels(
      { kind: 'node', id: 'deck', revisionId: 'v2', anchorId: 'slide-4' },
      { title: 'Sprint review' },
      detail,
    ))).toBe('Sprint review · v2 · Slide 4');
  });

  it('says as much as the snapshot knows and no more', () => {
    expect(formatWorkReferenceLabel(workReferenceLabels(
      { kind: 'node', id: 'deck', revisionId: 'v2' },
      { title: 'Sprint review' },
      detail,
    ))).toBe('Sprint review · v2');
    expect(formatWorkReferenceLabel(workReferenceLabels(
      { kind: 'node', id: 'plain' },
      undefined,
      undefined,
    ))).toBeNull();
  });

  it('keys a chip by the scope and the thing it points at', () => {
    expect(workReferenceChipId({
      version: 1, personId: 'dev-connor', day: '2026-09-21', timezone: 'UTC',
      target: { kind: 'node', id: 'deck', revisionId: 'v2' },
    })).toBe('dev-connor:node:deck');
  });
});
