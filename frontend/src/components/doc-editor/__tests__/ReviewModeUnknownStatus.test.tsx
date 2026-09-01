// Pins the unknown-status guard in the app's forked ReviewMode.
//
// `SectionReview['status']` is a union at compile time only: reviews come off
// the Yjs map or the reviews API, and the API validates nothing beyond "status
// is truthy". Before `statusStyle()`, one review carrying an unmapped status
// (a peer on a newer build, a hand-written API call, the lifecycle module's
// `in_review`) threw inside `sections.map` and blanked the WHOLE review view.
// The assertion that matters is the last one: the other sections survive.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';

import type { Section, SectionReview } from '../../../types/document';

// The rich-text editor is irrelevant to a review verdict and drags in Y.js.
vi.mock('@connorhoehn/realtime-modules/adapters/tiptap', () => ({
  TiptapEditor: () => null,
}));
vi.mock('../SectionComments', () => ({ default: () => null }));

import ReviewMode from '../ReviewMode';

// The whole point is a status the union does not admit, so the cast is the
// test subject — not a shortcut around the type.
const UNKNOWN = 'in_review' as unknown as SectionReview['status'];

function section(id: string, title: string): Section {
  return { id, title, type: 'notes', content: '', items: [], order: 0 } as unknown as Section;
}

function review(patch: Partial<SectionReview> = {}): SectionReview {
  return {
    userId: 'u-2',
    displayName: 'Grace Hopper',
    status: 'approved',
    timestamp: '2026-08-16T10:00:00.000Z',
    ...patch,
  };
}

function renderReview(
  sectionReviews: Record<string, SectionReview[]>,
  sections: Section[] = [section('s-1', 'Scope'), section('s-2', 'Timeline'), section('s-3', 'Risks')],
) {
  return render(
    <ReviewMode
      sections={sections}
      participants={[]}
      userId="u-1"
      getSectionFragment={() => null}
      ydoc={null as never}
      provider={null}
      sectionReviews={sectionReviews}
      reviewSection={vi.fn()}
    />,
  );
}

afterEach(() => cleanup());

describe('an unmapped review status', () => {
  it('renders instead of throwing, showing the raw status string', () => {
    expect(() =>
      renderReview({ 's-1': [review({ userId: 'u-1', displayName: 'Ada', status: UNKNOWN })] }),
    ).not.toThrow();

    const badge = screen.getByTestId('section-s-1-status');
    expect(badge).toHaveAttribute('data-status', 'in_review');
    expect(badge).toHaveTextContent('in_review');
  });

  it("shows another reviewer's unknown verdict rather than dropping it", () => {
    renderReview({ 's-1': [review({ status: UNKNOWN, comment: 'Still with legal' })] });

    // The verdict block is the one place a reviewer's reason is readable; an
    // unknown status must not make their objection vanish from the section.
    const block = screen.getByTestId('section-s-1-reason-u-2');
    expect(block).toHaveTextContent('Still with legal');
    expect(block).toHaveTextContent('Grace Hopper');
    expect(block).toHaveTextContent('in_review');
  });

  it('does not blank the rest of the document', () => {
    renderReview({
      's-1': [review({ userId: 'u-3', displayName: 'Alan Turing', status: UNKNOWN })],
      's-2': [review({ userId: 'u-1', displayName: 'Ada', status: 'approved' })],
    });

    // Every sibling section, the progress bar and the summary all used to go
    // down with the single bad row.
    expect(screen.getByTestId('review-section-s-1')).toBeInTheDocument();
    expect(screen.getByTestId('review-section-s-2')).toBeInTheDocument();
    expect(screen.getByTestId('review-section-s-3')).toBeInTheDocument();
    expect(screen.getByTestId('review-progress-text')).toHaveTextContent('1 of 3 sections reviewed by you');
    expect(screen.getByTestId('section-s-2-status')).toHaveTextContent('Approved');
    expect(screen.getByTestId('review-summary')).toBeInTheDocument();
  });
});

describe('the three mapped statuses still render as before', () => {
  const cases: Array<[SectionReview['status'], string, string]> = [
    ['approved', 'Approved', '✓'],
    ['reviewed', 'Reviewed', '—'],
    ['changes_requested', 'Changes Requested', '!'],
  ];

  it.each(cases)('%s renders its label and icon', (status, label, icon) => {
    renderReview({ 's-1': [review({ userId: 'u-1', displayName: 'Ada', status })] });

    const badge = screen.getByTestId('section-s-1-status');
    expect(badge).toHaveAttribute('data-status', status);
    expect(badge).toHaveTextContent(label);
    expect(badge).toHaveTextContent(icon);
  });

  it.each(cases)('%s is not relabelled on another reviewer', (status, label) => {
    renderReview({ 's-1': [review({ status, comment: 'A reason' })] });

    expect(screen.getByTestId('section-s-1-reason-u-2')).toHaveTextContent(label);
  });
});
