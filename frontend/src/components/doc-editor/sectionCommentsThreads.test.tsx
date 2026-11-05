// frontend/src/components/doc-editor/sectionCommentsThreads.test.tsx
//
// SectionComments renders its threads through the library's CommentThreadNode
// (ui-components 2.501.0; the local CommentThread.tsx copy was removed). This
// pins the seam: threads and nested replies render, and a reply posted from a
// thread reaches onAddComment with the parent comment's id.
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import SectionComments from './SectionComments';
import type { CommentThread } from '../../types/document';

const thread: CommentThread = {
  id: 'c1', text: 'Is the date right?', userId: 'u1', displayName: 'Ana Ruiz', color: '#3b82f6',
  timestamp: new Date().toISOString(), parentCommentId: null,
  replies: [{
    id: 'c2', text: 'Yes, Thursday.', userId: 'u2', displayName: 'Ben Ito', color: '#10b981',
    timestamp: new Date().toISOString(), parentCommentId: 'c1', replies: [],
  }],
};

describe('SectionComments over the library CommentThreadNode', () => {
  it('renders the thread and its reply', () => {
    render(<SectionComments comments={[thread]} onAddComment={vi.fn()} />);
    expect(screen.getByText('Is the date right?')).toBeInTheDocument();
    expect(screen.getByText('Yes, Thursday.')).toBeInTheDocument();
  });

  it('posts a reply under the comment it was written on', () => {
    const onAddComment = vi.fn();
    render(<SectionComments comments={[thread]} onAddComment={onAddComment} />);
    fireEvent.click(screen.getByTestId('comment-reply-button-c1'));
    const box = screen.getAllByRole('textbox').at(-1)!;
    fireEvent.change(box, { target: { value: 'Thanks' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(onAddComment).toHaveBeenCalledWith('Thanks', 'c1');
  });
});
