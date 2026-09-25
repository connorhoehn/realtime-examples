// Pins the ask in front of the card's delete ×.
//
// Two things can go wrong here and both are silent. The × sits on a card whose
// own click OPENS the document, so a delete path that loses `stopPropagation`
// navigates the user into a document while asking whether to destroy it. And
// the dialog must name the card that was actually clicked — the list re-pages
// and re-sorts underneath it, so a title re-derived from the array at answer
// time can point at a different document than the one the user aimed at.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';

import DocumentListPage, { type DocumentInfo } from '../DocumentListPage';
import { rowMenuTrigger, setSearchDocs } from './documentSearchMock';

vi.mock('@connorhoehn/realtime-modules/client', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useDocumentSearch: (await import('./documentSearchMock')).fakeUseDocumentSearch,
}));


const onDeleteDocument = vi.fn();
const onOpenDocument = vi.fn();

function doc(patch: Partial<DocumentInfo> = {}): DocumentInfo {
  return {
    id: 'doc-1',
    title: 'Q3 Launch Plan',
    type: 'plan',
    status: 'draft',
    createdBy: 'u-1',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    icon: '📄',
    ...patch,
  };
}

function renderList(documents: DocumentInfo[] = [doc()]) {
  setSearchDocs(documents);
  return render(
    <DocumentListPage
      documents={documents}
      presence={{}}
      onOpenDocument={onOpenDocument}
      onCreateDocument={vi.fn()}
      onDeleteDocument={onDeleteDocument}
      onJumpToUser={vi.fn()}
    />,
  );
}

/** Delete lives in the row's ⋯ menu. */
function clickDelete(id = 'doc-1') {
  fireEvent.click(rowMenuTrigger(id));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Delete…' }));
}

const dialog = () => screen.queryByRole('dialog');
const confirmBtn = () => screen.getByTestId('confirm-dialog-confirm');
const cancelBtn = () => screen.getByTestId('confirm-dialog-cancel');

beforeEach(() => vi.clearAllMocks());
afterEach(() => cleanup());

describe('deleting a document from the list', () => {
  it('asks nothing until Delete… is picked', () => {
    renderList();
    expect(dialog()).toBeNull();
    expect(onDeleteDocument).not.toHaveBeenCalled();
  });

  it('names the document on the card that was clicked', () => {
    renderList([doc({ id: 'doc-1', title: 'Q3 Launch Plan' }), doc({ id: 'doc-2', title: 'Retro Notes' })]);
    clickDelete('doc-2');

    // Scoped to the dialog: the card behind it also says "Retro Notes", and a
    // page-wide match would pass even if the dialog named nothing at all.
    expect(dialog()).toHaveTextContent(/Retro Notes/);
    expect(dialog()).not.toHaveTextContent(/Q3 Launch Plan/);
    expect(dialog()).toHaveTextContent(/leaves the workspace for everyone/i);
  });

  it('does not open the document it is asking about', () => {
    renderList();
    clickDelete();
    expect(onOpenDocument).not.toHaveBeenCalled();
  });

  it('labels the confirm control with the verb, never "OK"', () => {
    renderList();
    clickDelete();

    expect(confirmBtn()).toHaveTextContent(/^Delete$/);
    expect(confirmBtn()).not.toHaveTextContent(/^OK$/i);
  });

  it('does not put focus on the destructive control', () => {
    renderList();
    clickDelete();

    expect(document.activeElement).not.toBe(confirmBtn());
    expect(document.activeElement).toBe(cancelBtn());
  });

  it('confirming deletes the same id the old prompt deleted', () => {
    renderList([doc({ id: 'doc-1' }), doc({ id: 'doc-2', title: 'Retro Notes' })]);
    clickDelete('doc-2');
    fireEvent.click(confirmBtn());

    expect(onDeleteDocument).toHaveBeenCalledTimes(1);
    expect(onDeleteDocument).toHaveBeenCalledWith('doc-2');
    expect(dialog()).toBeNull();
  });

  it('cancelling touches nothing', () => {
    renderList();
    clickDelete();
    fireEvent.click(cancelBtn());

    expect(onDeleteDocument).not.toHaveBeenCalled();
    expect(dialog()).toBeNull();
  });

  it('falls back to a placeholder rather than naming nothing', () => {
    renderList([doc({ title: '' })]);
    clickDelete();

    expect(dialog()).toHaveTextContent(/Untitled document/);
  });
});
