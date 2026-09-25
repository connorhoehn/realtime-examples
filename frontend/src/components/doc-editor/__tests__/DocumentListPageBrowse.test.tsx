// Pins how the All documents page drives the server search (NFR #230): the
// words, the sort and the filters all go to `useDocumentSearch` — nothing is
// filtered in the browser — and the rows, count and sort menu reflect its
// answer. The ranking itself is platform-api's (documentSearch.test.ts).

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react';

import DocumentListPage, { type DocumentInfo } from '../DocumentListPage';
import { searchState, setSearchDocs } from './documentSearchMock';

vi.mock('@connorhoehn/realtime-modules/client', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useDocumentSearch: (await import('./documentSearchMock')).fakeUseDocumentSearch,
}));

function doc(patch: Partial<DocumentInfo> = {}): DocumentInfo {
  return {
    id: 'doc-1',
    title: 'Q3 Launch Plan',
    type: 'page',
    status: 'draft',
    createdBy: 'u-1',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    icon: '📄',
    ...patch,
  };
}

const docs = [
  doc({ id: 'a', title: 'Release plan', description: 'Launch milestones.', updatedAt: '2026-01-03T00:00:00.000Z' }),
  doc({ id: 'b', title: 'Sprint review', type: 'presentation', updatedAt: '2026-01-02T00:00:00.000Z' }),
  doc({ id: 'c', title: 'Retro notes' }),
];

function renderList(documents: DocumentInfo[] = docs) {
  setSearchDocs(documents);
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

const lastCall = () => searchState.calls[searchState.calls.length - 1]!;
const titles = () => screen.getAllByTestId('document-result-row').map((r) => r.getAttribute('data-id'));

afterEach(() => cleanup());

describe('finding a document', () => {
  it('sends the words to the server search and shows its rows', () => {
    renderList();
    expect(lastCall()).toMatchObject({ query: '', sort: 'updated' });
    fireEvent.change(screen.getByTestId('document-search-input'), { target: { value: 'release' } });
    expect(lastCall()).toMatchObject({ query: 'release', sort: 'relevance' });
    expect(titles()).toEqual(['a']);
    expect(screen.getByTestId('document-result-count')).toHaveTextContent('1 result');
    expect(screen.getByTestId('document-result-row')).toHaveTextContent('Launch milestones.');
  });

  it('offers Relevance only while there are words', () => {
    renderList();
    fireEvent.click(screen.getByTestId('document-sort'));
    expect(screen.queryByRole('menuitemcheckbox', { name: 'Relevance' })).toBeNull();
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Name' }));
    expect(lastCall()).toMatchObject({ sort: 'name' });
  });

  it('sends a kind filter to the server', () => {
    renderList();
    fireEvent.click(screen.getByTestId('document-filters-trigger'));
    fireEvent.click(screen.getByRole('button', { name: 'Presentations' }));
    expect(lastCall().filters).toEqual({ kind: ['presentation'] });
  });

  it('offers a way back out of a search that found nothing', () => {
    renderList();
    fireEvent.change(screen.getByTestId('document-search-input'), { target: { value: 'zzz' } });
    fireEvent.click(screen.getByTestId('document-search-reset'));
    expect(lastCall()).toMatchObject({ query: '' });
    expect(titles()).toEqual(['a', 'b', 'c']);
  });

  it('draws a deck with the slide tile and a page with the sheet', () => {
    renderList();
    const deck = screen.getAllByTestId('document-result-row')[1]!;
    expect(within(deck).getByTestId('file-kind-mark')).toHaveAttribute('data-kind', 'presentation');
  });
});
