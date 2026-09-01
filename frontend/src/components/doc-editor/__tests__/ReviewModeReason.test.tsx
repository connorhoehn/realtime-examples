// Pins the reason behind a rejection.
//
// "Changes Requested" used to submit on click, so the author got a yellow badge
// and nothing else — the hook and the API have carried a `comment` all along,
// nobody was filling it. These tests hold two halves together: the reason is
// collected and actually reaches reviewSection as the third argument, AND it is
// rendered where a verdict is shown. Either half alone leaves the same bug.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';

import type { Section, SectionReview } from '../../../types/document';

// The rich-text editor is irrelevant to a review verdict and drags in Y.js.
vi.mock('@connorhoehn/realtime-modules/adapters/tiptap', () => ({
  TiptapEditor: () => null,
}));
vi.mock('../SectionComments', () => ({ default: () => null }));

import ReviewMode from '../ReviewMode';

const reviewSection = vi.fn();

function section(id: string, title: string): Section {
  return {
    id,
    title,
    type: 'notes',
    content: '',
    items: [],
    order: 0,
  } as unknown as Section;
}

function review(patch: Partial<SectionReview> = {}): SectionReview {
  return {
    userId: 'u-2',
    displayName: 'Grace Hopper',
    status: 'changes_requested',
    timestamp: '2026-08-16T10:00:00.000Z',
    ...patch,
  };
}

function renderReview(sectionReviews: Record<string, SectionReview[]> = {}) {
  return render(
    <ReviewMode
      sections={[section('s-1', 'Scope'), section('s-2', 'Timeline')]}
      participants={[]}
      userId="u-1"
      getSectionFragment={() => null}
      ydoc={null as never}
      provider={null}
      sectionReviews={sectionReviews}
      reviewSection={reviewSection}
    />,
  );
}

const requestBtn = () => screen.getByTestId('section-s-1-review-changes-requested');
const reasonInput = () => screen.getByTestId('section-s-1-reason-input');
const submitBtn = () => screen.getByTestId('section-s-1-reason-submit');

beforeEach(() => vi.clearAllMocks());
afterEach(() => cleanup());

describe('requesting changes', () => {
  it('asks for a reason instead of submitting on click', () => {
    renderReview();
    fireEvent.click(requestBtn());

    expect(screen.getByTestId('section-s-1-reason-form')).toBeInTheDocument();
    expect(reviewSection).not.toHaveBeenCalled();
  });

  it('will not submit an empty reason', () => {
    renderReview();
    fireEvent.click(requestBtn());

    expect(submitBtn()).toBeDisabled();
    fireEvent.click(submitBtn());
    expect(reviewSection).not.toHaveBeenCalled();
  });

  it('treats whitespace as empty', () => {
    renderReview();
    fireEvent.click(requestBtn());
    fireEvent.change(reasonInput(), { target: { value: '   \n  ' } });

    expect(submitBtn()).toBeDisabled();
    fireEvent.click(submitBtn());
    expect(reviewSection).not.toHaveBeenCalled();
  });

  it('passes the reason as the third argument, trimmed', () => {
    renderReview();
    fireEvent.click(requestBtn());
    fireEvent.change(reasonInput(), { target: { value: '  Q3 dates contradict the roadmap  ' } });
    fireEvent.click(submitBtn());

    expect(reviewSection).toHaveBeenCalledTimes(1);
    expect(reviewSection).toHaveBeenCalledWith('s-1', 'changes_requested', 'Q3 dates contradict the roadmap');
  });

  it('closes the form once the reason is submitted', () => {
    renderReview();
    fireEvent.click(requestBtn());
    fireEvent.change(reasonInput(), { target: { value: 'Needs numbers' } });
    fireEvent.click(submitBtn());

    expect(screen.queryByTestId('section-s-1-reason-form')).toBeNull();
  });

  it('cancelling drops the draft and sends nothing', () => {
    renderReview();
    fireEvent.click(requestBtn());
    fireEvent.change(reasonInput(), { target: { value: 'Half a thought' } });
    fireEvent.click(screen.getByTestId('section-s-1-reason-cancel'));

    expect(reviewSection).not.toHaveBeenCalled();
    fireEvent.click(requestBtn());
    expect(reasonInput()).toHaveValue('');
  });
});

describe('approving and marking reviewed', () => {
  it('does not force a reason', () => {
    renderReview();
    fireEvent.click(screen.getByTestId('section-s-1-review-approved'));
    expect(reviewSection).toHaveBeenCalledWith('s-1', 'approved');

    fireEvent.click(screen.getByTestId('section-s-2-review-reviewed'));
    expect(reviewSection).toHaveBeenCalledWith('s-2', 'reviewed');
  });
});

describe('showing a captured reason', () => {
  it("renders another reviewer's reason next to their verdict", () => {
    renderReview({ 's-1': [review({ comment: 'The scope skips migration' })] });

    const block = screen.getByTestId('section-s-1-reason-u-2');
    expect(block).toHaveTextContent('The scope skips migration');
    expect(block).toHaveTextContent('Grace Hopper');
    expect(block).toHaveTextContent('Changes Requested');
  });

  it('renders your own reason back to you', () => {
    renderReview({ 's-1': [review({ userId: 'u-1', displayName: 'Ada', comment: 'Rewriting this myself' })] });

    const block = screen.getByTestId('section-s-1-reason-u-1');
    expect(block).toHaveTextContent('Rewriting this myself');
    expect(block).toHaveTextContent('You');
  });

  it('repeats the reason in the document review summary', () => {
    renderReview({ 's-1': [review({ comment: 'The scope skips migration' })] });

    const summary = screen.getByTestId('review-summary-reasons-u-2');
    expect(summary).toHaveTextContent('Scope:');
    expect(summary).toHaveTextContent('The scope skips migration');
  });

  it('shows nothing extra when a verdict carries no reason', () => {
    renderReview({ 's-1': [review({ status: 'approved', comment: undefined })] });

    expect(screen.queryByTestId('section-s-1-reason-u-2')).toBeNull();
    expect(screen.queryByTestId('review-summary-reasons-u-2')).toBeNull();
  });
});
