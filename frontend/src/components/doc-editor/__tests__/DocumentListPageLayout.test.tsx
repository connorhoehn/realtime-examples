// Pins the All documents header as drawn in the mockup (exec-ac864c57):
// "All documents" + the readable count, Upload and New ▾ — no breadcrumb and
// no subtitle — and that New ▾'s kinds open the new-document modal on that
// kind. Pixels are the mockup-compare tool's job.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';

import DocumentListPage, { type DocumentInfo } from '../DocumentListPage';
import { setSearchDocs } from './documentSearchMock';

vi.mock('@connorhoehn/realtime-modules/client', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useDocumentSearch: (await import('./documentSearchMock')).fakeUseDocumentSearch,
}));

const doc: DocumentInfo = {
  id: 'doc-1', title: 'Q3 Launch Plan', type: 'page', status: 'draft', createdBy: 'u-1',
  createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', icon: '📄',
};

function renderList(extra: Partial<Parameters<typeof DocumentListPage>[0]> = {}) {
  setSearchDocs([doc]);
  return render(
    <DocumentListPage
      documents={[doc]}
      presence={{}}
      onOpenDocument={vi.fn()}
      onCreateDocument={vi.fn()}
      onDeleteDocument={vi.fn()}
      onJumpToUser={vi.fn()}
      {...extra}
    />,
  );
}

afterEach(() => cleanup());

describe('the All documents header', () => {
  it('is the title and the count, with no breadcrumb or subtitle', () => {
    renderList();
    expect(screen.getByRole('heading', { name: 'All documents' })).toBeTruthy();
    expect(screen.getByTestId('document-list-total')).toHaveTextContent('1');
    expect(screen.queryByRole('navigation', { name: /breadcrumb/i })).toBeNull();
    expect(screen.queryByText(/Find your work/)).toBeNull();
  });

  it('shows Upload only when the route can take files, and hands them over', () => {
    const { unmount } = renderList();
    expect(screen.queryByTestId('document-upload')).toBeNull();
    unmount();
    const onUploadFiles = vi.fn();
    renderList({ onUploadFiles });
    const file = new File(['# Notes'], 'notes.md', { type: 'text/markdown' });
    fireEvent.change(screen.getByTestId('document-upload-input'), { target: { files: [file] } });
    expect(onUploadFiles).toHaveBeenCalledWith([file]);
  });

  it('New ▾ → Diagram opens the new-document modal', () => {
    renderList();
    fireEvent.click(screen.getByTestId('new-document-btn'));
    fireEvent.click(screen.getByRole('menuitem', { name: /Diagram/ }));
    expect(screen.getByRole('dialog', { name: /Create New Document/i })).toBeTruthy();
  });
});
