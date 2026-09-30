// The page composer with the REAL ContextComposer (no stub): what the page's
// wiring (useDocumentComposer) renders once the library draws it — the strip's
// `/ commands` hint and paperclip, the `Workflow ⌄` menu turning Send into
// "Prepare run", the task strip, and the page's test ids.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { DocumentComposerHarness } from './documentComposerHarness';

const SUMMARIES = [
  { id: 'doc-summary', name: 'Summarise', kind: 'document', workType: 'documents', status: 'published', mark: '▤' },
];
vi.mock('@connorhoehn/realtime-modules/client', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  usePipelineCatalog: () => ({ entries: [], summaries: SUMMARIES, groups: () => [], loading: false, refresh: () => {} }),
  useRunDraft: () => ({ save: vi.fn(async () => ({})), drafts: [], loading: false }),
}));
vi.mock('../../../hooks/useAgentRunStatus', () => ({
  requestAgentEdit: vi.fn(),
  useAgentRunStatus: () => () => undefined,
}));
vi.mock('../../../hooks/useChatAttachmentUpload', () => ({
  useChatAttachmentUpload: () => ({ uploadAll: vi.fn(), uploadOne: vi.fn() }),
}));

afterEach(cleanup);

// Tiptap measures the caret; jsdom has no layout.
beforeAll(() => {
  const rects = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] }) as unknown as DOMRectList;
  const rect = () => ({ x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) }) as DOMRect;
  for (const proto of [Range.prototype, Element.prototype]) {
    if (!proto.getClientRects) Object.assign(proto, { getClientRects: rects });
    if (!proto.getBoundingClientRect) Object.assign(proto, { getBoundingClientRect: rect });
  }
});

const composer = () => screen.getByTestId('page-composer');
/** Focus expands the idle row to the full card (the strip lives there). */
async function expand() {
  const input = composer().querySelector('.ProseMirror') as HTMLElement;
  await act(async () => { input.focus(); fireEvent.focusIn(input); });
}

describe('useDocumentComposer in the real ContextComposer', () => {
  it('arrives in Agent mode even with a conversation; Chat is ⌥1 away with the muted "/ commands" and the paperclip', async () => {
    render(<DocumentComposerHarness documentId="d1" documentTitle="Plan" idToken="t" displayName="Connor" onChatSend={vi.fn(async () => true)} chatChannel="doc:d1" />);
    expect(screen.getByTestId('page-composer-dock')).toBeTruthy();
    // Arrives as the one-line idle row, in Agent mode; focus brings the card.
    expect(composer()).toHaveAttribute('data-collapsed', 'true');
    expect(composer()).toHaveAttribute('data-mode', 'agent');
    await expand();
    expect(composer()).toHaveAttribute('data-collapsed', 'false');
    // ⌥1: Chat.
    await act(async () => { fireEvent.keyDown(composer().querySelector('.ProseMirror')!, { altKey: true, code: 'Digit1', key: '¡' }); });
    await waitFor(() => expect(composer()).toHaveAttribute('data-mode', 'chat'));
    await waitFor(() => expect(screen.getByTestId('page-composer-commands-hint').textContent).toBe('/ commands'));
    expect(screen.getByRole('button', { name: 'Attach files' })).toBeTruthy();
  });

  it('Agent mode (no conversation): "/ commands" stays, the paperclip is absent — not disabled', async () => {
    render(<DocumentComposerHarness documentId="d1" documentTitle="Plan" idToken="t" displayName="Connor" />);
    await expand();
    await waitFor(() => expect(screen.getByTestId('page-composer-commands-hint').textContent).toBe('/ commands'));
    expect(screen.queryByRole('button', { name: 'Attach files' })).toBeNull();
  });

  it('Workflow ⌄ lists the pipelines; a pick turns Send into "Prepare run"', async () => {
    render(<DocumentComposerHarness documentId="d1" documentTitle="Plan" idToken="t" displayName="Connor" workflows />);
    await expand();
    fireEvent.click(await screen.findByTestId('page-composer-dock-workflow'));
    fireEvent.click(await screen.findByTestId('page-composer-dock-workflow-doc-summary'));
    await waitFor(() => expect(screen.getByTestId('page-composer-send').textContent).toMatch(/Prepare run/));
  });

  it('the page task shows as the strip joined to the composer', async () => {
    let finish: (v: { ok: true }) => void = () => {};
    const onMakeDeck = vi.fn(() => new Promise<{ ok: true }>((r) => { finish = r; }));
    render(<DocumentComposerHarness documentId="d1" documentTitle="Plan" idToken="t" displayName="Connor" onMakeDeck={onMakeDeck} />);
    await expand();
    await act(async () => { fireEvent.click(screen.getByTestId('page-composer-mode-menu')); });
    fireEvent.click(await screen.findByTestId('page-action-make-deck'));
    expect(onMakeDeck).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('page-task-strip-phase').textContent).toBe('Drafting slides');
    await act(async () => { finish({ ok: true }); });
    expect(screen.getByTestId('page-task-strip-phase').textContent).toBe('Opened the deck');
  });
});
