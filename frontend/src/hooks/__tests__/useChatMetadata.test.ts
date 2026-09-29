/**
 * What survives the trip from the wire to the renderer.
 *
 * This mapper used to be an ALLOW-LIST, and it was the wrong default: a field
 * it did not name was a field the renderer never saw, silently. It cost the
 * same bug twice — a document event rendered as grey text, a shared document
 * as a line of text with a URL in it — and both times everything typechecked
 * and every test passed. The only symptom was in the browser.
 *
 * So the rule is inverted: metadata passes through, and only the two fields
 * consumed as STRUCTURE are re-derived, because a malformed one of those is a
 * render crash rather than a bad string.
 */
import { describe, expect, it } from 'vitest';
import { toChatMessage } from '../useChat';

const wire = (metadata: Record<string, unknown>) => ({
  id: 'm1',
  clientId: 'c1',
  channel: 'general',
  message: 'hello',
  timestamp: '2026-09-05T08:00:00.000Z',
  metadata,
}) as never;

describe('metadata a producer added without telling this file', () => {
  it('reaches the renderer', () => {
    const out = toChatMessage(wire({ kind: 'document', documentId: 'd1', title: 'RFC' }));
    expect(out.metadata).toMatchObject({ kind: 'document', documentId: 'd1', title: 'RFC' });
  });

  it('carries a share descriptor through', () => {
    const out = toChatMessage(wire({ share: { kind: 'document', id: 'd1' } }));
    expect(out.metadata?.share).toEqual({ kind: 'document', id: 'd1' });
  });

  // The point of the inversion: a field nobody here has heard of still lands.
  it('carries a field this mapper has never heard of', () => {
    const out = toChatMessage(wire({ somethingNew: { a: 1 } }));
    expect((out.metadata as Record<string, unknown>).somethingNew).toEqual({ a: 1 });
  });

  it('keeps the rich body', () => {
    const out = toChatMessage(wire({ html: '<p>hi</p>' }));
    expect(out.metadata?.html).toBe('<p>hi</p>');
  });
});

describe('the fields that are still re-derived', () => {
  it('rebuilds a reply quote with its defaults', () => {
    const out = toChatMessage(wire({ replyTo: { messageId: 'm0' } }));
    expect(out.metadata?.replyTo).toEqual({ messageId: 'm0', author: 'Unknown', text: '' });
  });

  // A quote with no target cannot be jumped to; rendering it would be a dead
  // control on every recipient's screen.
  it('drops a reply quote that names no message', () => {
    const out = toChatMessage(wire({ replyTo: { author: 'Hank' } }));
    expect(out.metadata?.replyTo).toBeUndefined();
  });

  it('does not let the raw quote through unchecked', () => {
    const out = toChatMessage(wire({ replyTo: 'not an object' }));
    expect(out.metadata?.replyTo).toBeUndefined();
  });

  // An attachment is consumed structurally — a junk entry is a render crash in
  // every recipient's thread, which is a remarkably cheap denial of service.
  it('keeps only attachments that structurally are ones', () => {
    const out = toChatMessage(wire({
      attachments: [
        { id: 'a1', url: 'https://gw/a1', name: 'ok.png', size: 1, contentType: 'image/png' },
        { name: 'no id or url' },
        'garbage',
      ],
    }));
    expect(out.attachments).toHaveLength(1);
    expect(out.attachments?.[0]?.id).toBe('a1');
  });

  it('does not leave the raw attachments array in metadata', () => {
    const out = toChatMessage(wire({ attachments: ['garbage'] }));
    expect((out.metadata as Record<string, unknown> | undefined)?.attachments).toBeUndefined();
  });
});

describe('the sender', () => {
  it('carries the authenticated userId, which survives a reconnect', () => {
    const out = toChatMessage({ ...(wire({}) as object), userId: 'dev-bob' } as never);
    expect(out.userId).toBe('dev-bob');
  });

  it('has no userId when the server stamped none', () => {
    expect(toChatMessage(wire({})).userId).toBeUndefined();
  });
});

describe('a run card promoted to the document it created', () => {
  const edited = (metadata: Record<string, unknown>) => ({ ...(wire(metadata) as object), editedAt: '2026-09-05T08:01:00.000Z' }) as never;

  it('does not read as edited — the server advanced the card, nobody rewrote it', () => {
    const out = toChatMessage(edited({ kind: 'document', documentId: 'd1', title: 'pizza oven', run: { runId: 'r1', pipelineId: 'chat-agent-loop' } }));
    expect(out.editedAt).toBeUndefined();
    expect(out.metadata).toMatchObject({ kind: 'document', documentId: 'd1', run: { runId: 'r1' } });
  });

  it('a person\'s own edit still says so', () => {
    expect(toChatMessage(edited({})).editedAt).toBe('2026-09-05T08:01:00.000Z');
    expect(toChatMessage(edited({ kind: 'document', documentId: 'd1', title: 'RFC' })).editedAt).toBe('2026-09-05T08:01:00.000Z');
  });
});
