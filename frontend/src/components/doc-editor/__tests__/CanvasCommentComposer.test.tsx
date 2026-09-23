// Pins the comment trigger's two promises to the toolbar it sits in:
//
//   - a disabled trigger SAYS why — "Select some text to comment on it" — so
//     an empty selection reads as a precondition rather than a broken button;
//   - the trigger follows `useDocumentToolbarSize()` from the library bar,
//     labelled when the bar is wide and an icon otherwise. The labelled
//     button is what pushed the toolbar onto a third row at 1280px.
//
// The editor is null throughout: that is the "nothing selected" case the
// composer itself short-circuits to, and it keeps ProseMirror out of a test
// about a button.

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import * as Y from 'yjs';

const toolbarSize = vi.fn<() => 'wide' | 'medium' | 'narrow'>(() => 'wide');

vi.mock('@connorhoehn/ui-components/doc-editor', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@connorhoehn/ui-components/doc-editor')>();
  return { ...actual, useDocumentToolbarSize: () => toolbarSize() };
});

import CanvasCommentComposer from '../canvas/CanvasCommentComposer';

function renderComposer() {
  return render(
    <CanvasCommentComposer
      editor={null}
      ydoc={new Y.Doc()}
      fragmentKey="body"
      editable
      onSubmit={vi.fn()}
    />,
  );
}

const trigger = () => screen.getByTestId('canvas-comment-selection');

beforeEach(() => toolbarSize.mockReturnValue('wide'));
afterEach(() => cleanup());

describe('with nothing selected', () => {
  it('is disabled and explains what to do first', () => {
    renderComposer();
    const button = trigger();
    expect(button).toBeDisabled();
    expect(button.getAttribute('title')).toBe('Select some text to comment on it');
  });

  it('keeps the same explanation on the icon form', () => {
    toolbarSize.mockReturnValue('narrow');
    renderComposer();
    const button = trigger();
    expect(button).toBeDisabled();
    expect(button.getAttribute('title')).toBe('Select some text to comment on it');
  });
});

describe('following the toolbar size', () => {
  it('is a labelled button when the bar is wide', () => {
    renderComposer();
    expect(trigger().textContent).toBe('Comment');
  });

  it.each(['medium', 'narrow'] as const)('is an icon with an accessible name at %s', (size) => {
    toolbarSize.mockReturnValue(size);
    renderComposer();
    const button = trigger();
    expect(button.textContent).toBe('');
    expect(button.getAttribute('aria-label')).toBe('Comment');
  });
});
