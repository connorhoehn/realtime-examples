// Pins the document index's FLUID layout — the fix for the page scrolling
// sideways at 1280 and 1640 (visual audit: scrollWidth 1720 in a 1640 window).
//
// jsdom lays nothing out and knows no container queries, so this cannot
// measure a width. What it pins instead is the mechanism, each half of which
// was the bug when missing:
//
//   - the table is `table-fixed` inside a `@container` card, so the columns
//     are sized from the card and a long nowrap title is truncated rather
//     than widening the table past its card;
//   - the owner column keeps only the avatar below the `@5xl` (64rem)
//     container breakpoint and brings the name back above it — and BOTH
//     states are container variants. The library stylesheet loads after ours
//     and ships plain `w-16` / `hidden` in the same layer, so a base class
//     here silently beats our `@5xl:` rule (measured: the column never
//     widened past 64px). A test that finds `hidden` or `w-16` on these
//     elements has found that regression;
//   - a truncated title still hands over its full text as a tooltip.
//
// The real measurement (`scrollWidth === clientWidth` at 1640 and 1280) is
// the visual audit's job.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, within } from '@testing-library/react';

import DocumentListPage, { type DocumentInfo } from '../DocumentListPage';

function doc(patch: Partial<DocumentInfo> = {}): DocumentInfo {
  return {
    id: 'doc-1',
    title: 'Q3 Launch Plan',
    type: 'Document',
    status: 'draft',
    createdBy: 'u-1',
    createdByName: 'Zoe',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    icon: '📄',
    ...patch,
  };
}

function renderList(documents: DocumentInfo[]) {
  return render(
    <DocumentListPage
      documents={documents}
      presence={{}}
      onOpenDocument={vi.fn()}
      onCreateDocument={vi.fn()}
      onDeleteDocument={vi.fn()}
      onJumpToUser={vi.fn()}
    />,
  );
}

afterEach(() => cleanup());

describe('the documents table has no width of its own', () => {
  it('is table-fixed inside a container-query card, and carries no fixed width', () => {
    renderList([doc()]);
    const table = screen.getByTestId('document-table');
    expect(table.classList.contains('table-fixed')).toBe(true);
    // Any `w-[...]`, `min-w-[...]` or `w-<n>` on the table would put the
    // 1359px-in-an-883px-card bug back under a different name. (`w-full`
    // is the library's own and is the fluid case, so it is allowed.)
    expect(Array.from(table.classList).some((c) => /^(min-)?w-(\[|\d)/.test(c))).toBe(false);
    // The card is the container the column plan measures against.
    const card = table.closest('.\\@container');
    expect(card).not.toBeNull();
  });

  it('truncates a long title in the name column and keeps the full one as its tooltip', () => {
    const long = 'A title long enough that auto layout would have widened the whole table to fit it';
    renderList([doc({ title: long })]);
    const title = screen.getByTestId('document-card-title');
    expect(title.classList.contains('truncate')).toBe(true);
    expect(title.getAttribute('title')).toBe(long);
    // Its cell clips, so the truncation has an edge to truncate against.
    expect(title.closest('td')?.classList.contains('overflow-hidden')).toBe(true);
  });
});

describe('the owner column', () => {
  it('collapses to the avatar in a narrow card, by a container variant and not by `hidden`', () => {
    renderList([doc()]);
    const chip = screen.getByTestId('document-card-owner');
    const label = within(chip).getByText('Zoe');
    expect(label.classList.contains('@max-5xl:hidden')).toBe(true);
    expect(label.classList.contains('hidden')).toBe(false);
    // Collapsed or not, the chip still says who it is.
    expect(chip.getAttribute('title')).toBe('Zoe');
  });

  it('sizes its heading from the same plan, both states as variants', () => {
    renderList([doc()]);
    const th = screen.getByTestId('document-sort-owner');
    expect(th.classList.contains('@max-5xl:w-20')).toBe(true);
    expect(th.classList.contains('@5xl:w-44')).toBe(true);
    expect(Array.from(th.classList).some((c) => /^w-/.test(c))).toBe(false);
  });
});
