// The pipelines composer with the REAL ContextComposer (no stub): the idle
// row every page shares, the card on focus with the "Draft only ⌄" select
// beside Send, and Chat/Terminal off with their reasons in the mode menu.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ContextComposer } from '@connorhoehn/ui-components/social/rich-composer';
import { PIPELINES_CHAT_UNAVAILABLE, PIPELINES_COMPOSER_CONTEXT, usePipelinesComposer, type UsePipelinesComposerOptions } from '../usePipelinesComposer';

vi.mock('../../../hooks/useAgentRunStatus', () => ({ useAgentRunStatus: () => () => undefined }));
vi.mock('@connorhoehn/realtime-modules/client/pipelines', () => ({ generatePipelineDraft: vi.fn(), newPipelineDraftRequestId: () => 'req-1' }));

afterEach(cleanup);
beforeAll(() => {
  const rects = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] }) as unknown as DOMRectList;
  const rect = () => ({ x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) }) as DOMRect;
  for (const proto of [Range.prototype, Element.prototype]) {
    if (!proto.getClientRects) Object.assign(proto, { getClientRects: rects });
    if (!proto.getBoundingClientRect) Object.assign(proto, { getBoundingClientRect: rect });
  }
});

function Harness(options: UsePipelinesComposerOptions) {
  return <ContextComposer context={PIPELINES_COMPOSER_CONTEXT} {...usePipelinesComposer(options)} data-testid="pipelines-composer-dock" composerTestId="pipelines-composer" />;
}
const composer = () => screen.getByTestId('pipelines-composer');
const input = () => composer().querySelector('.ProseMirror') as HTMLElement;

describe('usePipelinesComposer in the real ContextComposer', () => {
  it('idles as one row with the reference chip; focus brings the card with the send option and "Create draft"', async () => {
    render(<Harness idToken="t" onOpenPipeline={vi.fn()} onOpenRun={vi.fn()} onOpenTemplates={vi.fn()} onStartBlank={vi.fn()} />);
    expect(screen.getByTestId('pipelines-composer-dock')).toBeTruthy();
    expect(composer()).toHaveAttribute('data-collapsed', 'true');
    expect(screen.getByTestId('pipelines-composer-references')).toHaveTextContent('All pipelines');
    expect(screen.queryByTestId('pipelines-send-option')).toBeNull();
    expect(screen.getByTestId('pipelines-composer-send')).toHaveTextContent('Create draft');
    await act(async () => { input().focus(); fireEvent.focusIn(input()); });
    expect(composer()).toHaveAttribute('data-collapsed', 'false');
    expect(screen.getByTestId('pipelines-send-option')).toHaveTextContent('Draft only');
    expect(screen.getByTestId('pipelines-composer-insert')).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByTestId('pipelines-composer-mode-menu')); });
    expect(screen.getByTestId('pipelines-composer-mode-menu-list')).toHaveTextContent(PIPELINES_CHAT_UNAVAILABLE);
  });
});
