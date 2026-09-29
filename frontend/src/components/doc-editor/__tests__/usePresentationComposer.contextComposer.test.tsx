// The deck composer with the REAL ContextComposer (no stub): the page
// composer's idle row with the slide chip, the card on focus with the scope
// switch, and the deck actions under `Agent ⌄`.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { DeckSpec } from '@connorhoehn/ui-components/doc-editor';
import { ContextComposer } from '@connorhoehn/ui-components/social/rich-composer';
import { usePresentationComposer, type UsePresentationComposerOptions } from '../usePresentationComposer';
import type { UseDeckAgentResult } from '../useDeckAgent';
import type { UseDocumentTaskResult } from '../useDocumentTask';

afterEach(cleanup);
beforeAll(() => {
  const rects = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] }) as unknown as DOMRectList;
  const rect = () => ({ x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) }) as DOMRect;
  for (const proto of [Range.prototype, Element.prototype]) {
    if (!proto.getClientRects) Object.assign(proto, { getClientRects: rects });
    if (!proto.getBoundingClientRect) Object.assign(proto, { getBoundingClientRect: rect });
  }
});

const SPEC: DeckSpec = {
  title: 'Release',
  slides: [
    { id: 'cover', layout: 'title', title: 'Release', sources: [] },
    { id: 'decisions', layout: 'bullets', title: 'Decisions', bullets: ['Ship Thursday'], sources: [] },
  ],
};
const agent = {
  revise: vi.fn(), createSlide: vi.fn(), generateDeck: vi.fn(), cancel: vi.fn(), undo: vi.fn(), canUndo: false, busy: false, pending: null,
  generatingSlideIds: [], lastResult: null, error: null, clearError: vi.fn(),
  status: { active: [], recent: [], generatingSlideIds: [], isGenerating: false, get: () => undefined },
} as unknown as UseDeckAgentResult;
const documentTask = { task: null, loop: {}, deck: {} } as unknown as UseDocumentTaskResult;

function Harness(options: UsePresentationComposerOptions) {
  return <ContextComposer context={{ kind: 'document', id: options.documentId, title: options.deckTitle }} {...usePresentationComposer(options)} data-testid="presentation-composer-dock" composerTestId="presentation-composer" />;
}
const composer = () => screen.getByTestId('presentation-composer');
const input = () => composer().querySelector('.ProseMirror') as HTMLElement;

describe('usePresentationComposer in the real ContextComposer', () => {
  it('idles as one row naming the slide; focus brings the scope switch and the deck actions under Agent ⌄', async () => {
    render(<Harness documentId="d1" idToken="t" deckTitle="Release" spec={SPEC} agent={agent} selectedSlideId="decisions" documentTask={documentTask} generateSources={[]} />);
    expect(composer()).toHaveAttribute('data-collapsed', 'true');
    expect(screen.getByTestId('presentation-composer-references')).toHaveTextContent('Release · Slide 2');
    expect(screen.queryByTestId('presentation-composer-scope')).toBeNull();
    await act(async () => { input().focus(); fireEvent.focusIn(input()); });
    expect(composer()).toHaveAttribute('data-collapsed', 'false');
    expect(screen.getByTestId('presentation-composer-scope')).toBeTruthy();
    expect(screen.getByTestId('presentation-composer-send')).toHaveTextContent('Run agent');
    await act(async () => { fireEvent.click(screen.getByTestId('presentation-composer-mode-menu')); });
    expect(await screen.findByTestId('deck-action-create-slide')).toBeTruthy();
    expect(screen.getByTestId('deck-action-whole-deck')).toBeTruthy();
  });
});
