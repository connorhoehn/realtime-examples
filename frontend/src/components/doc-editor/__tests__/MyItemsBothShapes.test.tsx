/**
 * @vitest-environment jsdom
 */
// My Items has to reach the item on BOTH shapes.
//
// Two separate breaks lived here. The first — the list was derived by walking
// `sections`, so it was permanently empty on a page — is fixed in
// useMyMentionsAndTasks. The second survived it: the rows appeared, and
// clicking one still did nothing, because the panel handed the page a section
// id and a canvas has none. This asserts the landmark actually travels.

import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import MyMentionsPanel from '../MyMentionsPanel';
import { scrollToDocumentTarget } from '../canvas/scrollToDocumentTarget';
import type { MyItem } from '../../../hooks/useMyMentionsAndTasks';

const sectionMention: MyItem = {
  kind: 'mention',
  sectionId: 'sec-goals',
  sectionTitle: 'Goals',
  commentId: 'c-legacy',
  authorName: 'Ada',
  authorColor: '#3b82f6',
  commentText: '@you can you look at this',
  timestamp: new Date().toISOString(),
};

// What a canvas comment actually looks like: anchored to a text range, so the
// section id is empty and the comment id is the whole address.
const canvasMention: MyItem = {
  ...sectionMention,
  sectionId: '',
  sectionTitle: '',
  commentId: 'c-anchored',
};

// NOT `document.body.innerHTML = ''` — that rips the container out from under
// Testing Library's own cleanup and every test fails with "the node to be
// removed is not a child of this node".
afterEach(() => {
  localStorage.clear();
});

describe('MyMentionsPanel navigation', () => {
  it('passes the section id on a legacy document', () => {
    const onNavigate = vi.fn();
    render(
      <MyMentionsPanel items={[sectionMention]} onNavigateToSection={onNavigate} onClose={vi.fn()} />,
      { wrapper: MemoryRouter },
    );
    fireEvent.click(screen.getByText('@you can you look at this'));
    expect(onNavigate).toHaveBeenCalledWith('sec-goals', 'c-legacy');
  });

  it('passes the comment id on a page-shaped document', () => {
    const onNavigate = vi.fn();
    render(
      <MyMentionsPanel items={[canvasMention]} onNavigateToSection={onNavigate} onClose={vi.fn()} />,
      { wrapper: MemoryRouter },
    );
    fireEvent.click(screen.getByText('@you can you look at this'));
    // Without the second argument this call carries no usable landmark at all.
    expect(onNavigate).toHaveBeenCalledWith('', 'c-anchored');
  });

  // End to end through the same resolver the page uses: what the panel emits
  // has to be something the document can actually be navigated by.
  it('what the panel emits resolves to a real element on both shapes', () => {
    const calls: Array<[string, string | undefined]> = [];
    const onNavigate = (sectionId: string, commentId?: string) => {
      calls.push([sectionId, commentId]);
    };

    document.body.insertAdjacentHTML(
      'beforeend',
      '<div id="section-sec-goals"></div><span data-comment-id="c-anchored"></span>',
    );

    const { rerender } = render(
      <MyMentionsPanel items={[sectionMention]} onNavigateToSection={onNavigate} onClose={vi.fn()} />,
      { wrapper: MemoryRouter },
    );
    fireEvent.click(screen.getByText('@you can you look at this'));

    rerender(
      <MyMentionsPanel items={[canvasMention]} onNavigateToSection={onNavigate} onClose={vi.fn()} />,
    );
    fireEvent.click(screen.getByText('@you can you look at this'));

    expect(calls).toHaveLength(2);
    for (const [sectionId, commentId] of calls) {
      expect(scrollToDocumentTarget({ sectionId, commentId })).toBe(true);
    }
  });
});
