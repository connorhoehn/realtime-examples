// A conversation's composer binding: `#` document references come from the
// documents domain (title contains, most recent first, top 8), and the chips a
// person picked travel as `metadata.documents` — the key ChatPanel renders.
//
// No composer is rendered: the hook returns the props the host spreads onto
// ui-components' `ContextComposer`, whose behaviour is the library's business.
// What THIS hook owns is those props and what it does with the ComposedMessage
// it gets back.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { useConversationComposer, type ConversationComposerProps, type UseConversationComposerOptions } from '../useConversationComposer';
import type { DocumentInfo } from '../../../hooks/useDocuments';

type ComposerProps = Required<Pick<ConversationComposerProps, 'onSend'>> & ConversationComposerProps;

const h = vi.hoisted(() => ({
  upload: vi.fn(),
  complete: null as null | ((transfer: Record<string, unknown>) => void),
  composerProps: null as ComposerProps | null,
  documents: null as DocumentInfo[] | null,
}));

/** Stands in for the host: calls the hook and keeps what it returns. */
function Host(options: UseConversationComposerOptions) {
  h.composerProps = useConversationComposer(options) as ComposerProps;
  return null;
}
vi.mock('../../../contexts/IdentityContext', () => ({
  useIdentityContext: () => ({ userId: 'u-ada', displayName: 'Ada', userEmail: null, idToken: 'tok', onSignOut: vi.fn() }),
}));
vi.mock('../../../hooks/usePeopleDirectory', () => ({ usePeopleDirectory: () => [] }));
vi.mock('@connorhoehn/realtime-modules/client', () => ({
  useFileUpload: (_channel: string, options: { onComplete: (transfer: Record<string, unknown>) => void }) => { h.complete = options.onComplete; return { upload: h.upload, transfers: [], cancelTransfer: vi.fn(), removeCompleted: vi.fn() }; },
}));
vi.mock('../../../providers/DocumentsDomainProvider', () => ({
  useDocumentsDomainOptional: () => (h.documents ? { documents: h.documents, createDocument: vi.fn(), presence: {}, updateDocumentMeta: vi.fn() } : null),
}));

const doc = (id: string, title: string, updatedAt: string, extra: Partial<DocumentInfo> = {}): DocumentInfo => ({
  id, title, type: 'custom', status: 'active', createdBy: 'u-ada', createdAt: updatedAt, updatedAt, icon: '📄', ...extra,
});

const DOCS: DocumentInfo[] = [
  doc('d-old', 'Retro notes', '2026-08-02T00:00:00Z', { icon: '📝' }),
  doc('d-road', 'Roadmap', '2026-09-08T00:00:00Z', { type: 'Spec', icon: '🗺️' }),
  doc('d-plan', 'Roadmap review plan', '2026-09-07T00:00:00Z'),
  doc('d-rm2', 'Old roadmap', '2026-01-01T00:00:00Z'),
];

afterEach(() => { cleanup(); h.composerProps = null; h.documents = null; h.complete = null; h.upload.mockReset(); });

const CONTEXT = { mode: 'chat' as const, context: { kind: 'conversation' as const, id: 'general', title: 'General' } };
const composed = (over: Partial<Parameters<ComposerProps['onSend']>[0]>) => ({ html: '', text: '', mentions: [], files: [], ...over });

describe('useConversationComposer # document references', () => {
  it('searches the domain\'s documents by title, case-insensitively, most recently updated first, with the type or day as the hint', async () => {
    h.documents = DOCS;
    render(<Host channel="room:design" onSend={vi.fn()} />);
    const rows = await h.composerProps!.onSearchDocuments!('ROADMAP');
    expect(rows.map((r) => r.id)).toEqual(['d-road', 'd-plan', 'd-rm2']);
    expect(rows[0]).toMatchObject({ id: 'd-road', label: 'Roadmap', icon: '🗺️' });
    expect(rows[0]!.hint).toMatch(/^Spec · /);
    // An untyped page's hint is just when it was touched.
    expect(rows[1]!.hint).not.toMatch(/custom/);
    expect(await h.composerProps!.onSearchDocuments!('nothing like this')).toEqual([]);
  });

  it('caps the menu at eight, newest first', async () => {
    h.documents = Array.from({ length: 12 }, (_, i) => doc(`d-${i}`, `Note ${i}`, `2026-09-${String(i + 1).padStart(2, '0')}T00:00:00Z`));
    render(<Host channel="room:design" onSend={vi.fn()} />);
    const rows = await h.composerProps!.onSearchDocuments!('note');
    expect(rows).toHaveLength(8);
    expect(rows[0]!.id).toBe('d-11');
  });

  it('offers no # search without a documents domain, so an embedded chat-only host has no dead trigger', () => {
    h.documents = null;
    render(<Host channel="room:design" onSend={vi.fn()} />);
    expect(h.composerProps!.onSearchDocuments).toBeUndefined();
  });

  it('sends the referenced documents as metadata.documents, beside mentions and the command', async () => {
    h.documents = DOCS;
    const onSend = vi.fn();
    render(<Host channel="room:design" onSend={onSend} />);
    const command = { trigger: '/open', argument: { id: 'd-road', label: 'Roadmap' } };
    await h.composerProps!.onSend(composed({
      text: 'see #Roadmap and @Bob',
      html: '<p>see #Roadmap</p>',
      mentions: [{ id: 'u-bob', label: 'Bob' }],
      documents: [{ id: 'd-road', label: 'Roadmap' }],
      command,
    }), CONTEXT);
    expect(onSend).toHaveBeenCalledTimes(1);
    const [text, metadata, cmd] = onSend.mock.calls[0] as [string, Record<string, unknown>, unknown];
    expect(text).toBe('see #Roadmap and @Bob');
    expect(metadata).toEqual({ mentions: [{ id: 'u-bob', label: 'Bob' }], documents: [{ id: 'd-road', label: 'Roadmap' }], html: '<p>see #Roadmap</p>' });
    expect(cmd).toBe(command);
  });

  it('leaves metadata off entirely for a plain message with no references', async () => {
    h.documents = DOCS;
    const onSend = vi.fn();
    render(<Host channel="room:design" onSend={onSend} />);
    await h.composerProps!.onSend(composed({ text: 'hi', documents: [] }), CONTEXT);
    expect(onSend).toHaveBeenCalledWith('hi', undefined, undefined);
  });
});


describe('useConversationComposer send acceptance', () => {
  it('returns an upload failure to the composer and never sends a promised attachment', async () => {
    h.upload.mockRejectedValueOnce(new Error('Upload unavailable'));
    const send = vi.fn(); const busy = vi.fn();
    render(<Host channel="general" onSend={send} onSendingChange={busy} />);
    await act(async () => {
      await expect(h.composerProps!.onSend(composed({ text: 'Review', files: [new File(['deck'], 'review.pptx')] }), CONTEXT)).rejects.toThrow('Upload unavailable');
    });
    expect(send).not.toHaveBeenCalled();
    expect(busy.mock.calls).toEqual([[true], [false]]);
  });

  it('waits for the authenticated completion before accepting a message with attachments', async () => {
    h.upload.mockResolvedValueOnce({ transferId: 'server-transfer' });
    const send = vi.fn();
    render(<Host channel="general" onSend={send} />);
    let sending!: unknown;
    await act(async () => { sending = h.composerProps!.onSend(composed({ text: 'Review', files: [new File(['deck'], 'review.pptx')] }), CONTEXT); });
    expect(send).not.toHaveBeenCalled();
    await act(async () => {
      h.complete!({ mine: true, transferId: 'server-transfer', filename: 'review.pptx', size: 4, contentType: 'application/octet-stream', downloadUrl: '/download/server-transfer' });
      await (sending as Promise<unknown>);
    });
    expect(send).toHaveBeenCalledWith('Review', { attachments: [expect.objectContaining({ id: 'server-transfer', name: 'review.pptx' })] }, undefined);
  });

  it('retains a draft when leaving during an upload instead of sending into the new conversation', async () => {
    let uploadDone!: (value: { transferId: string }) => void;
    h.upload.mockReturnValueOnce(new Promise((resolve) => { uploadDone = resolve; }));
    const oldSend = vi.fn(); const newSend = vi.fn(); const busy = vi.fn();
    const view = render(<Host channel="general" onSend={oldSend} onSendingChange={busy} />);
    let sending!: Promise<unknown>;
    await act(async () => { sending = Promise.resolve(h.composerProps!.onSend(composed({ text: 'General only', files: [new File(['x'], 'note.txt')] }), CONTEXT)); });
    const rejected = expect(sending).rejects.toThrow('Conversation changed');
    view.rerender(<Host channel="peer-dm" onSend={newSend} />);
    await act(async () => { await rejected; uploadDone({ transferId: 'late' }); });
    expect(oldSend).not.toHaveBeenCalled(); expect(newSend).not.toHaveBeenCalled();
    expect(busy.mock.calls).toEqual([[true], [false]]);
    expect(h.composerProps!.disabled).toBe(false);
  });
});
