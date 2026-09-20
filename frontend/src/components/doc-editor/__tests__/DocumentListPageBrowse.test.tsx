// Pins the browse affordances on the document index: search, sort, the owner
// column, and the type chip's suppression rule.
//
// The chip rule is the subtle one. A chip that reads "Document" on every row
// is not metadata, it is a column of the same word — but the SAME chip is real
// information the moment a workspace holds more than one type. So the test has
// to assert both halves; asserting only "it renders" or only "it doesn't"
// pins the wrong thing and lets the other case regress silently.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react';

import DocumentListPage, {
  type DocumentInfo,
  type PresenceInfo,
} from '../DocumentListPage';

function doc(patch: Partial<DocumentInfo> = {}): DocumentInfo {
  return {
    id: 'doc-1',
    title: 'Q3 Launch Plan',
    type: 'Document',
    status: 'draft',
    createdBy: 'u-1',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    icon: '📄',
    ...patch,
  };
}

function renderList(
  documents: DocumentInfo[],
  presence: Record<string, PresenceInfo[]> = {},
) {
  return render(
    <DocumentListPage
      documents={documents}
      presence={presence}
      onOpenDocument={vi.fn()}
      onCreateDocument={vi.fn()}
      onDeleteDocument={vi.fn()}
      onJumpToUser={vi.fn()}
    />,
  );
}

const search = () => screen.getByLabelText('Search documents by title');
const titles = () =>
  screen.queryAllByTestId('document-card-title').map((el) => el.textContent);

afterEach(() => cleanup());

// ---------------------------------------------------------------------------

describe('finding a document', () => {
  const three = [
    doc({ id: 'a', title: 'Q3 Launch Plan', updatedAt: '2026-03-01T00:00:00.000Z' }),
    doc({ id: 'b', title: 'Retro Notes', updatedAt: '2026-02-01T00:00:00.000Z' }),
    doc({ id: 'c', title: 'Launch Checklist', updatedAt: '2026-01-01T00:00:00.000Z' }),
  ];

  it('filters by title as you type', () => {
    renderList(three);
    expect(titles()).toHaveLength(3);

    fireEvent.change(search(), { target: { value: 'launch' } });

    expect(titles()).toEqual(['Q3 Launch Plan', 'Launch Checklist']);
    expect(screen.queryByTestId('document-card-b')).toBeNull();
  });

  it('matches case-insensitively and on a substring', () => {
    renderList(three);
    fireEvent.change(search(), { target: { value: 'RETRO' } });
    expect(titles()).toEqual(['Retro Notes']);
  });

  it('reports how much of the workspace survived the filter', () => {
    renderList(three);
    expect(screen.getByTestId('document-list-count')).toHaveTextContent('3 documents');

    fireEvent.change(search(), { target: { value: 'launch' } });
    expect(screen.getByTestId('document-list-count')).toHaveTextContent('2 of 3');
  });

  it('offers a way back out of a search that found nothing', () => {
    renderList(three);
    fireEvent.change(search(), { target: { value: 'zzz' } });

    // Not the "no documents yet" state — the workspace is not empty, the
    // SEARCH is, and telling someone to create their first document when
    // they have twelve is a lie.
    expect(screen.queryByTestId('documents-empty')).toBeNull();
    const none = screen.getByTestId('documents-no-matches');
    expect(none).toHaveTextContent(/No documents match/i);

    fireEvent.click(within(none).getByText('Clear search'));
    expect(titles()).toHaveLength(3);
  });

  it('still shows the create-your-first empty state on a truly empty workspace', () => {
    renderList([]);
    expect(screen.getByTestId('documents-empty')).toBeInTheDocument();
    expect(screen.queryByTestId('document-list-controls')).toBeNull();
  });
});

describe('revision history entry', () => {
  it('opens the selected document history without also opening its row', () => {
    const onOpenDocument = vi.fn();
    const onOpenHistory = vi.fn();
    render(
      <DocumentListPage
        documents={[doc()]}
        presence={{}}
        onOpenDocument={onOpenDocument}
        onOpenHistory={onOpenHistory}
        onCreateDocument={vi.fn()}
        onDeleteDocument={vi.fn()}
        onJumpToUser={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId('document-history-doc-1'));
    expect(onOpenHistory).toHaveBeenCalledWith('doc-1');
    expect(onOpenDocument).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------

describe('ordering the list', () => {
  const three = [
    doc({ id: 'a', title: 'Beta', updatedAt: '2026-02-01T00:00:00.000Z' }),
    doc({ id: 'b', title: 'Alpha', updatedAt: '2026-03-01T00:00:00.000Z' }),
    doc({ id: 'c', title: 'Gamma', updatedAt: '2026-01-01T00:00:00.000Z' }),
  ];

  it('defaults to most-recently-updated first', () => {
    renderList(three);
    expect(titles()).toEqual(['Alpha', 'Beta', 'Gamma']);
    expect(screen.getByTestId('document-sort-updated')).toHaveAttribute('aria-sort', 'descending');
  });

  it('sorts by title A→Z, then Z→A on a second click', () => {
    renderList(three);
    // `aria-sort` belongs to the header CELL; the thing you activate is the
    // button inside it. The two are deliberately separate elements.
    const header = screen.getByTestId('document-sort-title');
    const button = screen.getByTestId('document-sort-title-button');

    fireEvent.click(button);
    expect(titles()).toEqual(['Alpha', 'Beta', 'Gamma']);
    expect(header).toHaveAttribute('aria-sort', 'ascending');

    fireEvent.click(button);
    expect(titles()).toEqual(['Gamma', 'Beta', 'Alpha']);
    expect(header).toHaveAttribute('aria-sort', 'descending');
  });

  it('flips last-updated to oldest-first when asked twice', () => {
    renderList(three);
    fireEvent.click(screen.getByTestId('document-sort-updated-button'));
    expect(titles()).toEqual(['Gamma', 'Beta', 'Alpha']);
  });

  it('sorts by owner', () => {
    renderList([
      doc({ id: 'a', title: 'One', createdBy: 'u-1', createdByName: 'Zoe' }),
      doc({ id: 'b', title: 'Two', createdBy: 'u-2', createdByName: 'Ada' }),
    ]);
    fireEvent.click(screen.getByTestId('document-sort-owner-button'));
    expect(titles()).toEqual(['Two', 'One']);
  });

  // The heading used to be a `<th tabIndex={0}>` with its own Enter/Space
  // handler: operable, but a screen reader announced "Name, column header" and
  // gave no hint that a key did anything. It is a real button now, so the
  // platform supplies Enter and Space and announces the role — which is what
  // this test pins. Asserting the ROLE rather than firing a synthetic keydown
  // is the point: a keydown assertion passed on the old markup too.
  it('exposes each sortable heading as a button, not a focusable cell', () => {
    renderList(three);
    const button = screen.getByRole('button', { name: /Name/ });
    expect(button).toBeInTheDocument();
    expect(screen.getByTestId('document-sort-title')).not.toHaveAttribute('tabindex');

    fireEvent.click(button);
    expect(titles()).toEqual(['Alpha', 'Beta', 'Gamma']);
  });

  it('announces the new order, which aria-sort alone never does', () => {
    renderList(three);
    fireEvent.click(screen.getByTestId('document-sort-title-button'));
    expect(screen.getByTestId('document-sort-live')).toHaveTextContent(
      'Sorted by Name, ascending',
    );
  });
});

// ---------------------------------------------------------------------------

describe('the type chip', () => {
  it('does not render when it would say the same word on every row', () => {
    renderList([
      doc({ id: 'a', title: 'One', type: 'Document' }),
      doc({ id: 'b', title: 'Two', type: 'Document' }),
    ]);
    expect(screen.queryAllByText('Document')).toHaveLength(0);
  });

  it('renders as soon as the workspace holds more than one type', () => {
    renderList([
      doc({ id: 'a', title: 'One', type: 'Document' }),
      doc({ id: 'b', title: 'Two', type: 'Runbook' }),
    ]);
    expect(screen.getByText('Runbook')).toBeInTheDocument();
    expect(screen.getByText('Document')).toBeInTheDocument();
  });

  it('keeps the status chip, which varies', () => {
    renderList([doc({ status: 'draft' })]);
    expect(screen.getByText('draft')).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------

describe('the owner column', () => {
  it('prefers the name the server recorded at creation', () => {
    renderList([doc({ createdBy: 'u-1', createdByName: 'Ada Lovelace' })]);
    expect(screen.getByTestId('document-card-owner')).toHaveTextContent('Ada Lovelace');
  });

  it('falls back to a name anyone is publishing through presence', () => {
    // createdByName lives in a per-process sidecar, so it is null for every
    // document after a gateway restart — and the owner may be sitting in a
    // DIFFERENT document than this one.
    renderList([doc({ id: 'a', createdBy: 'u-9', createdByName: null })], {
      'other-doc': [{ userId: 'u-9', displayName: 'Grace H', color: '#f00' }],
    });
    expect(screen.getByTestId('document-card-owner')).toHaveTextContent('Grace H');
  });

  // The presence map above only holds people who are in a document that is
  // OPEN, and on this page none is — so it is usually empty and this was the
  // branch that actually ran. The list said "dev-eve" for the very document
  // whose own header says "Owned by Eve Thompson".
  it('falls back to the directory every other surface resolves names through', () => {
    renderList([doc({ createdBy: 'dev-eve', createdByName: null })]);
    expect(screen.getByTestId('document-card-owner')).toHaveTextContent('Eve Thompson');
  });

  it('still shows the raw id rather than inventing a name', () => {
    // The point of the old assertion, kept: somebody the directory has never
    // heard of gets their id. It is recognisable, and a confidently wrong
    // name is worse than an ugly right one.
    renderList([doc({ createdBy: 'u-nobody-knows', createdByName: null })]);
    expect(screen.getByTestId('document-card-owner')).toHaveTextContent('u-nobody-knows');
  });
});

// ---------------------------------------------------------------------------

describe('testids the e2e suite addresses', () => {
  it('keeps the per-row and title hooks on the new row shape', () => {
    renderList([doc({ id: 'doc-42', title: 'Q3 Launch Plan' })]);
    const row = screen.getByTestId('document-card-doc-42');
    expect(within(row).getByTestId('document-card-title')).toHaveTextContent('Q3 Launch Plan');
  });

  it('keeps the controls row to search and the count — no bulk conversion, no create button', () => {
    renderList([doc()]);
    const controls = screen.getByTestId('document-list-controls');
    expect(within(controls).getByTestId('document-search')).toBeInTheDocument();
    expect(within(controls).queryByTestId('bulk-migration-open')).toBeNull();
    // Create lives in the documents rail's header, not on this row.
    expect(within(controls).queryByTestId('new-document-btn')).toBeNull();
  });
});
