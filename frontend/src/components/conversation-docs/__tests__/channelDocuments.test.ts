// Merge rules for "the documents of this conversation".
//
// These are the rules that decide whether a document a colleague dropped into
// the thread is visible anywhere but the scrollback, so they are pinned here
// rather than left to a page test that needs a socket to reach them.

import { describe, it, expect } from 'vitest';
import {
  composeDocumentShare,
  documentUrl,
  mergeChannelDocuments,
  sharedDocumentRefs,
} from '../channelDocuments';

const CH = 'chat:dm:bob:hank';

function msg(metadata: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  return { metadata, content: 'x', timestamp: '2026-09-01T10:00:00.000Z', ...extra };
}

describe('sharedDocumentRefs', () => {
  it('reads a document CREATED in the channel (metadata.kind)', () => {
    const refs = sharedDocumentRefs([msg({ kind: 'document', documentId: 'd1', title: 'RFC' })]);
    expect(refs).toHaveLength(1);
    expect(refs[0]).toMatchObject({ documentId: 'd1', title: 'RFC' });
  });

  it('reads a document SHARED into the channel (metadata.share)', () => {
    const refs = sharedDocumentRefs([
      msg({ share: { kind: 'document', id: 'd2', title: 'Q3 Plan', url: 'http://x/documents/d2' } }),
    ]);
    expect(refs).toHaveLength(1);
    expect(refs[0]).toMatchObject({ documentId: 'd2', title: 'Q3 Plan' });
  });

  it('ignores ordinary messages', () => {
    expect(sharedDocumentRefs([msg({ html: '<p>hi</p>' }), { content: 'plain' }])).toEqual([]);
  });

  it('falls back to the message body when the ref carries no title', () => {
    const refs = sharedDocumentRefs([
      { metadata: { share: { kind: 'document', id: 'd3' } }, content: '📄 Launch checklist\nhttp://x' },
    ]);
    expect(refs[0]?.title).toBe('Launch checklist');
  });
});

describe('mergeChannelDocuments', () => {
  const created = {
    id: 'd1', title: 'Created here', createdBy: 'u-bob', channel: CH,
    updatedAt: '2026-09-02T10:00:00.000Z',
  };
  const elsewhere = {
    id: 'd9', title: 'Written elsewhere', createdBy: 'u-hank',
    updatedAt: '2026-09-03T10:00:00.000Z',
  };

  it('lists documents created in this channel', () => {
    const out = mergeChannelDocuments({
      channel: CH, documents: [created, elsewhere], messages: [],
    });
    expect(out.map((d) => d.documentId)).toEqual(['d1']);
  });

  // The list's icon is lost on a gateway restart; the card in the thread still has it.
  it('takes a created-here row\'s glyph from its card when the list has none', () => {
    const out = mergeChannelDocuments({
      channel: CH,
      documents: [created],
      messages: [msg({ kind: 'document', documentId: 'd1', title: 'Created here', icon: '📄' })],
    });
    expect(out).toEqual([expect.objectContaining({ documentId: 'd1', icon: '📄' })]);
  });

  it('also lists a document SHARED into the thread, though it was written elsewhere', () => {
    const out = mergeChannelDocuments({
      channel: CH,
      documents: [created, elsewhere],
      messages: [msg({ share: { kind: 'document', id: 'd9', title: 'stale title' } })],
    });
    expect(out.map((d) => d.documentId).sort()).toEqual(['d1', 'd9']);
    // The live document wins over whatever the card froze at post time.
    expect(out.find((d) => d.documentId === 'd9')?.title).toBe('Written elsewhere');
  });

  it('keeps a shared document this client cannot see, dated by the share', () => {
    const out = mergeChannelDocuments({
      channel: CH,
      documents: [],
      messages: [msg({ share: { kind: 'document', id: 'secret', title: 'Someone else’s page' } })],
    });
    expect(out).toEqual([
      expect.objectContaining({
        documentId: 'secret',
        title: 'Someone else’s page',
        updatedAt: '2026-09-01T10:00:00.000Z',
      }),
    ]);
  });

  it('does not list the same document twice when it is shared into its own channel', () => {
    const out = mergeChannelDocuments({
      channel: CH,
      documents: [created],
      messages: [
        msg({ kind: 'document', documentId: 'd1', title: 'Created here' }),
        msg({ share: { kind: 'document', id: 'd1', title: 'Created here' } }),
      ],
    });
    expect(out).toHaveLength(1);
  });

  it('reports how many people have the document open right now', () => {
    const out = mergeChannelDocuments({
      channel: CH,
      documents: [created],
      messages: [],
      presence: { d1: [{ userId: 'u-bob' }, { userId: 'u-hank' }] },
    });
    expect(out[0]?.activeEditors).toBe(2);
  });

  it('omits activeEditors rather than sending 0 — the panel hides the label on falsy', () => {
    const out = mergeChannelDocuments({
      channel: CH, documents: [created], messages: [], presence: { d1: [] },
    });
    expect(out[0]?.activeEditors).toBeUndefined();
  });

  it('names the creator through the directory, never by id', () => {
    const out = mergeChannelDocuments({
      channel: CH,
      documents: [created],
      messages: [],
      resolveCreator: (id) => (id === 'u-bob' ? 'Bob Martinez' : id),
    });
    expect(out[0]?.createdBy).toBe('Bob Martinez');
  });

  it('sorts newest first, undated last', () => {
    const out = mergeChannelDocuments({
      channel: CH,
      documents: [
        created,
        { id: 'd2', title: 'Newer', channel: CH, updatedAt: '2026-09-05T10:00:00.000Z' },
        { id: 'd3', title: 'Undated', channel: CH },
      ],
      messages: [],
    });
    expect(out.map((d) => d.documentId)).toEqual(['d2', 'd1', 'd3']);
  });

  it('selects nothing when no conversation is open', () => {
    expect(mergeChannelDocuments({ channel: null, documents: [created], messages: [] })).toEqual([]);
  });
});

describe('composeDocumentShare', () => {
  it('produces a card the library reader understands', () => {
    const { content, metadata } = composeDocumentShare(
      { id: 'd1', title: 'Q3 Plan', icon: '📘' },
      'http://app.test/documents/d1',
    );
    expect(content).toBe('📄 Q3 Plan\nhttp://app.test/documents/d1');
    expect(metadata.share).toEqual({
      kind: 'document', id: 'd1', title: 'Q3 Plan', url: 'http://app.test/documents/d1', icon: '📘',
    });
  });

  it('round-trips through the same reader ChatPanel uses', () => {
    const { content, metadata } = composeDocumentShare(
      { id: 'd1', title: 'Q3 Plan' },
      'http://app.test/documents/d1',
    );
    expect(sharedDocumentRefs([{ metadata, content }])[0]).toMatchObject({
      documentId: 'd1', title: 'Q3 Plan',
    });
  });

  it('names an untitled document rather than sending an empty card', () => {
    expect(composeDocumentShare({ id: 'd1', title: '   ' }, 'http://x/d1').content)
      .toContain('Untitled document');
  });

  it('clamps the BODY to the gateway limit but keeps the whole title in metadata', () => {
    const title = 'z'.repeat(2000);
    const { content, metadata } = composeDocumentShare({ id: 'd1', title }, 'http://x/d1');
    expect(content.length).toBeLessThanOrEqual(1000);
    expect((metadata.share as { title: string }).title).toHaveLength(2000);
  });
});

describe('documentUrl', () => {
  it('is absolute, so the card survives leaving this tab', () => {
    expect(documentUrl('d1', 'http://app.test')).toBe('http://app.test/documents/d1');
  });
});
