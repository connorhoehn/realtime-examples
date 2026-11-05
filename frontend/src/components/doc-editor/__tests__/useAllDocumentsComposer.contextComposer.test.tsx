// The All documents composer with the REAL ContextComposer (no stub): an
// agent-only idle row with the gathered documents as chips, and the card on
// focus with the "+" picker and `Workflow ⌄`, whose pick writes the command.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { promptContextStore, resetPromptContextStores } from '@connorhoehn/ui-components/hooks';
import { AllDocumentsComposer } from '../useAllDocumentsComposer';

vi.mock('@connorhoehn/realtime-modules/client', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  usePipelineCatalog: () => ({ entries: [], summaries: [
    { id: 'presentation-deck', name: 'Presentation from documents', kind: 'presentation', workType: 'documents', status: 'published', mark: '▣' },
  ], groups: () => [], loading: false, refresh: () => {} }),
}));

afterEach(cleanup);
beforeEach(() => { sessionStorage.clear(); resetPromptContextStores(); });
beforeAll(() => {
  const rects = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] }) as unknown as DOMRectList;
  const rect = () => ({ x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) }) as DOMRect;
  for (const proto of [Range.prototype, Element.prototype]) {
    if (!proto.getClientRects) Object.assign(proto, { getClientRects: rects });
    if (!proto.getBoundingClientRect) Object.assign(proto, { getBoundingClientRect: rect });
  }
});

const composer = () => screen.getByTestId('alldocs-composer');
const input = () => composer().querySelector('.ProseMirror') as HTMLElement;

describe('useAllDocumentsComposer in the real ContextComposer', () => {
  it('idles as one agent row with the chips; focus brings "+" and Workflow ⌄, and a pick writes /workflow', async () => {
    promptContextStore().add({ id: 'a', title: 'audit-a' });
    render(<AllDocumentsComposer idToken="t" searchDocuments={() => []} createDocument={vi.fn() as never} onOpenDocument={vi.fn()} />);
    expect(composer()).toHaveAttribute('data-collapsed', 'true');
    expect(screen.getByTestId('alldocs-composer-mode-pill')).toHaveTextContent('Agent');
    expect(screen.getByTestId('alldocs-composer-references')).toHaveTextContent('audit-a');
    expect(composer()).toHaveAttribute('data-reference-drop', 'ready');
    await act(async () => { input().focus(); fireEvent.focusIn(input()); });
    expect(composer()).toHaveAttribute('data-collapsed', 'false');
    expect(screen.getByTestId('alldocs-composer-references-action')).toBeTruthy();
    fireEvent.click(await screen.findByTestId('alldocs-composer-dock-workflow'));
    const item = await screen.findByTestId('alldocs-composer-dock-workflow-presentation-deck');
    act(() => { fireEvent.click(item); });
    expect(composer().textContent).toContain('/workflow presentation-deck');
  });
});
