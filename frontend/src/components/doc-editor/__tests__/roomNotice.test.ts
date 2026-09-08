// Which document events a room hears about, and how they read.
//
// The judgement being pinned here is the volume ceiling, not the wording: a
// room that receives an entry every time somebody ticks a checklist item is a
// room people mute, and a muted room does not deliver the one message that
// mattered either. So the tests that matter most are the REFUSALS — each one
// names a specific event that a future "just relay the activity feed" change
// would quietly readmit.

import { describe, it, expect } from 'vitest';
import { roomNoticeFor, collapseNotices, type RoomNoticeContext } from '../roomNotice';

const CTX: RoomNoticeContext = {
  documentId: 'doc-42',
  documentTitle: 'Q3 Launch Plan',
  documentUrl: 'https://app.test/documents/doc-42',
};

/** The predicate under test, minus the link line, for readable assertions. */
const firstLine = (text: string) => text.split('\n')[0];

describe('what a room is told', () => {
  it('relays a comment, quoting what was said', () => {
    const n = roomNoticeFor('doc.comment', { sectionId: 's1', text: 'can we cut scope here' }, CTX);
    expect(firstLine(n!.text)).toBe('💬 commented on “Q3 Launch Plan” — “can we cut scope here”');
  });

  it('relays a mention, and says who was named', () => {
    // The whole point of an @-mention is to reach someone who is NOT looking
    // at the document. Until this, it reached only the surface they were
    // already on.
    const n = roomNoticeFor('doc.mention', {
      sectionId: 's1',
      sectionTitle: 'Pricing',
      mentionedNames: ['Ana Ruiz'],
      commentText: 'can you check the table?',
    }, CTX);
    expect(firstLine(n!.text)).toBe(
      '@ mentioned Ana Ruiz on “Q3 Launch Plan” (Pricing) — “can you check the table?”',
    );
  });

  it('names several mentioned people the way a person would say it', () => {
    const two = roomNoticeFor('doc.mention', { mentionedNames: ['Ana', 'Bo'] }, CTX);
    expect(firstLine(two!.text)).toContain('mentioned Ana and Bo');
    const four = roomNoticeFor('doc.mention', { mentionedNames: ['Ana', 'Bo', 'Cy', 'Di'] }, CTX);
    expect(firstLine(four!.text)).toContain('mentioned Ana, Bo and 2 others');
  });

  it('relays a thread being REOPENED', () => {
    // A reversal of a settled decision is new information, and rare enough
    // that it cannot become noise.
    const n = roomNoticeFor('doc.unresolve_thread', { sectionId: 's1', commentId: 'c9' }, CTX);
    expect(firstLine(n!.text)).toBe('↩️ reopened a comment thread on “Q3 Launch Plan”');
  });

  it('relays lifecycle transitions in the words a person would use', () => {
    const cases: Array<[string, string]> = [
      ['submit_for_review', '🏷️ submitted “Q3 Launch Plan” for review'],
      ['withdraw', '🏷️ withdrew “Q3 Launch Plan” from review'],
      ['approve', '🏷️ approved “Q3 Launch Plan”'],
      ['request_changes', '🏷️ requested changes on “Q3 Launch Plan”'],
      ['revise', '🏷️ started revising “Q3 Launch Plan”'],
      ['reopen', '🏷️ reopened “Q3 Launch Plan”'],
      ['finalize', '🏷️ finalized “Q3 Launch Plan”'],
    ];
    for (const [action, expected] of cases) {
      const n = roomNoticeFor('doc.lifecycle', { action, from: 'draft', to: 'in_review' }, CTX);
      expect(firstLine(n!.text)).toBe(expected);
    }
  });

  it('describes an unknown lifecycle action by its destination, never by its id', () => {
    // An action added upstream should read as clumsy English in a room, not
    // leak `soft_archive_v2` into somebody's chat.
    const n = roomNoticeFor('doc.lifecycle', { action: 'soft_archive_v2', to: 'archived' }, CTX);
    expect(firstLine(n!.text)).toBe('🏷️ moved “Q3 Launch Plan” to archived');
    expect(n!.text).not.toContain('soft_archive_v2');
  });

  it('puts a way back into the document on every notice', () => {
    // A notice that says something changed and gives no way in has moved the
    // problem rather than solved it.
    for (const [type, detail] of [
      ['doc.comment', { text: 'hi' }],
      ['doc.mention', { mentionedNames: ['Ana'] }],
      ['doc.unresolve_thread', {}],
      ['doc.lifecycle', { action: 'finalize' }],
    ] as const) {
      const n = roomNoticeFor(type, detail as Record<string, unknown>, CTX);
      expect(n!.text.endsWith('\nhttps://app.test/documents/doc-42')).toBe(true);
    }
  });
});

describe('what a room is NOT told', () => {
  // Each of these is a specific event that "just forward the activity feed"
  // would readmit. They are listed one per test so a failure names the one
  // that got back in.

  it('refuses a share — the share has ALREADY posted its card into this channel', () => {
    // Two messages, seconds apart, in the same thread, saying the same thing.
    expect(roomNoticeFor('doc.share_to_room', { room: 'design' }, CTX)).toBeNull();
  });

  it('refuses a resolved thread — the expected ending of a discussion it already heard', () => {
    expect(roomNoticeFor('doc.resolve_thread', { sectionId: 's1', commentId: 'c9' }, CTX)).toBeNull();
  });

  it('refuses per-section review verdicts — twelve messages for one act of reviewing', () => {
    expect(roomNoticeFor('doc.review_approved', { sectionTitle: 'Pricing' }, CTX)).toBeNull();
    expect(roomNoticeFor('doc.review_changes', { sectionTitle: 'Pricing' }, CTX)).toBeNull();
  });

  it('refuses checklist churn', () => {
    expect(roomNoticeFor('doc.add_item', { sectionTitle: 'Pricing' }, CTX)).toBeNull();
  });

  it('refuses a storage-format migration nobody outside the page can see', () => {
    expect(roomNoticeFor('doc.canvas_converted', { sectionsConverted: 4 }, CTX)).toBeNull();
  });

  it('refuses anything it has never heard of', () => {
    expect(roomNoticeFor('doc.autosave', {}, CTX)).toBeNull();
    expect(roomNoticeFor('pipeline.run.started', {}, CTX)).toBeNull();
  });
});

describe('one act, one notice', () => {
  it('drops the comment when the same comment also mentioned somebody', () => {
    // handleAddComment publishes doc.comment and then doc.mention in the same
    // callback. Both are true; posting both puts one sentence in the room
    // twice, differing only in its leading icon. The mention wins because it
    // carries the same excerpt AND says who was named.
    const comment = roomNoticeFor('doc.comment', { sectionId: 's1', text: 'hey @Ana' }, CTX)!;
    const mention = roomNoticeFor('doc.mention', {
      sectionId: 's1', mentionedNames: ['Ana'], commentText: 'hey @Ana',
    }, CTX)!;

    const out = collapseNotices([comment, mention]);
    expect(out).toHaveLength(1);
    expect(out[0].eventType).toBe('doc.mention');
  });

  it('keeps a comment on a DIFFERENT section from a mention in the same batch', () => {
    const elsewhere = roomNoticeFor('doc.comment', { sectionId: 's2', text: 'unrelated' }, CTX)!;
    const mention = roomNoticeFor('doc.mention', {
      sectionId: 's1', mentionedNames: ['Ana'], commentText: 'hey @Ana',
    }, CTX)!;

    expect(collapseNotices([elsewhere, mention]).map((n) => n.eventType))
      .toEqual(['doc.comment', 'doc.mention']);
  });

  it('leaves a batch with no mentions alone', () => {
    const a = roomNoticeFor('doc.comment', { sectionId: 's1', text: 'one' }, CTX)!;
    const b = roomNoticeFor('doc.comment', { sectionId: 's2', text: 'two' }, CTX)!;
    expect(collapseNotices([a, b])).toHaveLength(2);
  });
});

describe('the identity of a fact', () => {
  it('gives the same act the same key, so a repeat can be recognised', () => {
    const a = roomNoticeFor('doc.comment', { sectionId: 's1', text: 'same' }, CTX)!;
    const b = roomNoticeFor('doc.comment', { sectionId: 's1', text: 'same' }, CTX)!;
    expect(a.key).toBe(b.key);
  });

  it('distinguishes different acts', () => {
    const a = roomNoticeFor('doc.comment', { sectionId: 's1', text: 'one' }, CTX)!;
    const b = roomNoticeFor('doc.comment', { sectionId: 's1', text: 'two' }, CTX)!;
    const c = roomNoticeFor('doc.comment', { sectionId: 's2', text: 'one' }, CTX)!;
    expect(new Set([a.key, b.key, c.key]).size).toBe(3);
  });

  it('treats the same lifecycle verb from different states as different transitions', () => {
    const a = roomNoticeFor('doc.lifecycle', { action: 'revise', from: 'in_review', to: 'draft' }, CTX)!;
    const b = roomNoticeFor('doc.lifecycle', { action: 'revise', from: 'changes_requested', to: 'draft' }, CTX)!;
    expect(a.key).not.toBe(b.key);
  });
});

describe('staying inside the wire limits', () => {
  it('never composes a body over the gateway 1000-character message limit', () => {
    // Over it is a server-side rejection, i.e. a notice that silently does not
    // appear. The title is the unbounded input — the excerpts are already
    // clipped by their publishers.
    const long: RoomNoticeContext = { ...CTX, documentTitle: 'X'.repeat(5_000) };
    const n = roomNoticeFor('doc.comment', { text: 'Y'.repeat(5_000) }, long)!;
    expect(n.text.length).toBeLessThanOrEqual(1000);
    // And still usable: the link survives the clamp.
    expect(n.text).toContain('https://app.test/documents/doc-42');
  });

  it('says "this document" rather than empty quotes before the CRDT has a title', () => {
    const n = roomNoticeFor('doc.comment', { text: 'hi' }, { ...CTX, documentTitle: '' })!;
    expect(firstLine(n.text)).toBe('💬 commented on this document — “hi”');
  });
});
