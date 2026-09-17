// The dialog that puts an existing document into a conversation.
//
// Mounted for real against the shipped ui-components dist, so a prop the
// library stopped honouring shows up here rather than on the live page.

import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ShareDocumentPicker } from '../ShareDocumentPicker';

afterEach(cleanup);

const DOCS = [
  { documentId: 'd1', title: 'Q3 Launch Plan', updatedAt: '2026-09-05T10:00:00.000Z' },
  { documentId: 'd2', title: 'Runbook', createdBy: 'Hank Anderson', activeEditors: 2 },
];

describe('ShareDocumentPicker', () => {
  it('renders nothing until it is opened', () => {
    render(
      <ShareDocumentPicker open={false} onClose={vi.fn()} documents={DOCS} onPick={vi.fn()} />,
    );
    expect(screen.queryByTestId('share-document-picker')).toBeNull();
  });

  it('names the conversation it is sending into', () => {
    render(
      <ShareDocumentPicker
        open onClose={vi.fn()} documents={DOCS} onPick={vi.fn()}
        conversationName="Hank Anderson"
      />,
    );
    // Two lines in the popover header: what this does, then where it is going.
    // The destination is the half that can be long, so it truncates on its own
    // rather than dragging the verb off with it.
    expect(screen.getByTestId('share-document-picker-title')).toHaveTextContent('Share a document');
    expect(screen.getByText('into Hank Anderson')).toBeTruthy();
  });

  it('lists the documents and hands back the one that was picked', () => {
    const onPick = vi.fn();
    render(<ShareDocumentPicker open onClose={vi.fn()} documents={DOCS} onPick={onPick} />);
    expect(screen.getAllByTestId('channel-document')).toHaveLength(2);
    fireEvent.click(screen.getByLabelText('Open Q3 Launch Plan'));
    expect(onPick).toHaveBeenCalledWith('d1');
  });

  it('shows who is in a document right now, so you can send the live one', () => {
    render(<ShareDocumentPicker open onClose={vi.fn()} documents={DOCS} onPick={vi.fn()} />);
    expect(screen.getByText(/2 editing/)).toBeTruthy();
  });

  it('filters by title', () => {
    render(<ShareDocumentPicker open onClose={vi.fn()} documents={DOCS} onPick={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Find a document to share'), {
      target: { value: 'runb' },
    });
    expect(screen.getAllByTestId('channel-document')).toHaveLength(1);
    expect(screen.getByText('Runbook')).toBeTruthy();
  });

  it('says the search found nothing — not that you have no documents', () => {
    render(<ShareDocumentPicker open onClose={vi.fn()} documents={DOCS} onPick={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Find a document to share'), {
      target: { value: 'zzz' },
    });
    expect(screen.getByTestId('share-document-picker-no-match')).toBeTruthy();
    expect(screen.queryByTestId('share-document-picker-empty')).toBeNull();
  });

  it('offers no search box and an honest empty state when there is nothing to send', () => {
    render(<ShareDocumentPicker open onClose={vi.fn()} documents={[]} onPick={vi.fn()} />);
    expect(screen.getByTestId('share-document-picker-empty')).toBeTruthy();
    expect(screen.queryByLabelText('Find a document to share')).toBeNull();
  });

  it('stops taking picks while a share is in flight', () => {
    const onPick = vi.fn();
    render(<ShareDocumentPicker open onClose={vi.fn()} documents={DOCS} onPick={onPick} sharing />);
    expect(screen.queryByLabelText('Open Q3 Launch Plan')).toBeNull();
  });
});
