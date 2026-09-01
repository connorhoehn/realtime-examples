// Pins WHERE the review gate on finalize lives, which is now the server.
//
// THE ASSUMPTION THIS FILE USED TO ENCODE, AND WHY IT WAS REVERSED
// ----------------------------------------------------------------
// It used to pin "warn, don't block": finalizing with sections still asking
// for changes had to name what was outstanding, change the confirm verb to
// "Finalize anyway", and then let the author through. The reasoning was
// written into the dialog copy — the outstanding requests "do not go away,
// they just stop being actionable until someone unlocks it."
//
// That reasoning depended entirely on Unlock existing. `finalized` is terminal
// now: there is no unlock, for anyone, ever. So "until someone unlocks it"
// has no referent, and finalizing over a pending review does not defer it, it
// makes it permanently unanswerable. An override that costs someone their
// unanswered review forever is not a warning-shaped decision, so the override
// is gone and the gate is real.
//
// The gate is enforced where a client cannot skip it. `finalize` carries
// `requiresAllReviews` in the transition table, so the server answers 409
// `reviews_outstanding` — see platform-api
// lib/__tests__/document-lifecycle.test.ts ("finalize is gated on outstanding
// reviews") and routes/__tests__/documentLifecycle.test.ts ("the OWNER is
// refused with 409 while a review is outstanding"), plus the live curl
// evidence in the change report.
//
// What is left to test HERE is the client half of that claim, and it is a
// claim about absence: the header must not manufacture a finalize control of
// its own, and must not offer a way around the server's answer. A header that
// re-derived finalize-ability from CRDT section reviews would look right and
// be exactly the second copy of the rules this change removed.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';

import DocumentHeader from '../DocumentHeader';
import type { DocumentMeta } from '../../../types/document';
import type { LifecycleAction } from '../../../hooks/useDocumentLifecycle';

const onLifecycleAction = vi.fn();

function meta(patch: Partial<DocumentMeta> = {}): DocumentMeta {
  return {
    id: 'doc-1',
    title: 'Q3 Launch Plan',
    sourceType: 'notes',
    sourceId: '',
    createdBy: 'u-1',
    createdAt: '',
    aiModel: '',
    status: 'draft',
    ...patch,
  };
}

function renderHeader(actions: LifecycleAction[], m: DocumentMeta = meta()) {
  return render(
    <DocumentHeader
      meta={m}
      mode="editor"
      onModeChange={vi.fn()}
      participants={[]}
      onUpdateMeta={vi.fn()}
      onExport={vi.fn()}
      onToggleHistory={vi.fn()}
      onClearDocument={vi.fn()}
      sections={[
        { id: 's-1', title: 'Scope' },
        { id: 's-2', title: 'Timeline' },
        { id: 's-3', title: 'Budget' },
      ]}
      lifecycleStatus="approved"
      lifecycleActions={actions}
      onLifecycleAction={onLifecycleAction}
    />,
  );
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => cleanup());

describe('the header does not decide finalize-ability for itself', () => {
  it('shows no finalize control when the server withheld it', () => {
    // This is what an outstanding review looks like from the client: the
    // server simply does not offer the action. The header has no other route
    // to one — it never inspects section reviews to decide.
    renderHeader(['reopen']);
    expect(screen.queryByTestId('lifecycle-action-finalize')).toBeNull();
  });

  it('shows it when the server offers it, and only then', () => {
    renderHeader(['reopen', 'finalize']);
    expect(screen.getByTestId('lifecycle-action-finalize')).toBeInTheDocument();
  });

  it('offers no CRDT fallback when the server withholds everything', () => {
    // The old header always had Finalize, whatever the server thought,
    // because it came off `meta.status`. An empty offer must now mean an
    // empty toolbar.
    renderHeader([], meta({ status: 'final' }));
    expect(screen.queryByTestId('lifecycle-action-finalize')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Finalize' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Unlock' })).toBeNull();
  });
});

describe('the finalize ask offers no override', () => {
  it('has no "anyway" verb on the confirm button', () => {
    // "Finalize anyway" was the override. Its absence is the point: there is
    // nothing left for the client to override, because the refusal is the
    // server's and arrives as a 409 rather than as a disabled button.
    renderHeader(['finalize']);
    fireEvent.click(screen.getByTestId('lifecycle-action-finalize'));
    expect(screen.getByTestId('confirm-dialog-confirm')).toHaveTextContent(/^Finalize$/);
    expect(screen.queryByText(/anyway/i)).toBeNull();
  });

  it('says the door does not reopen, instead of saying reviews can wait', () => {
    // The old copy promised the outstanding requests would become actionable
    // again "until someone unlocks it". Promising that now would be false.
    renderHeader(['finalize']);
    fireEvent.click(screen.getByTestId('lifecycle-action-finalize'));

    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent(/no unlock/i);
    expect(dialog).not.toHaveTextContent(/until someone unlocks/i);
    expect(dialog).not.toHaveTextContent(/stop being actionable/i);
  });

  it('states that no further reviews can be requested', () => {
    // The consequence a user needs before choosing a terminal state, and the
    // server enforces it too (a review request on a finalized document 409s).
    renderHeader(['finalize']);
    fireEvent.click(screen.getByTestId('lifecycle-action-finalize'));
    expect(screen.getByRole('dialog')).toHaveTextContent(/no further reviews/i);
  });
});
