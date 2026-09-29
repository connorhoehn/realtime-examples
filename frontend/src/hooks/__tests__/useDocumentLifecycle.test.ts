// Coverage for the document-lifecycle client.
//
// The contract under test:
//   - available actions come from the SERVER response, not a client-side
//     re-derivation of the role model;
//   - a 403 refusal reaches the caller as a usable message instead of being
//     swallowed (this codebase's recurring failure is buttons that do nothing);
//   - a lost compare-and-swap (409 "no longer in state") says something
//     DIFFERENT from a refusal — "someone else changed this" vs "you may not";
//   - an illegal-move 409 is NOT mistaken for a concurrency loss;
//   - two clicks in one tick submit once (guarded by a ref, not state);
//   - a fetch rejection sets error and does not throw.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import {
  useDocumentLifecycle,
  classifyFailure,
  legacyFinalClaim,
  type DocumentLifecycleView,
  type LifecycleAction,
} from '../useDocumentLifecycle';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const DOC_ID = 'doc-42';

function view(overrides: Partial<DocumentLifecycleView> = {}): DocumentLifecycleView {
  return {
    documentId: DOC_ID,
    status: 'in_review',
    ownerId: 'user-owner',
    updatedAt: '2026-08-16T00:00:00.000Z',
    updatedBy: 'user-owner',
    version: 3,
    history: [],
    implicit: false,
    ...overrides,
  };
}

function jsonOk(body: unknown) {
  return { ok: true, status: 200, json: async () => body };
}

function jsonErr(status: number, message: string) {
  return { ok: false, status, json: async () => ({ error: message }) };
}

/** GET /lifecycle answer. */
function getResponse(actions: LifecycleAction[], v: DocumentLifecycleView = view()) {
  return jsonOk({ lifecycle: v, availableActions: actions, outstandingReviews: [] });
}

function isTransitionCall(url: string): boolean {
  return url.includes('/lifecycle/transitions');
}

function renderLifecycle() {
  return renderHook(() => useDocumentLifecycle({ documentId: DOC_ID, idToken: 'tok' }));
}

beforeEach(() => {
  vi.restoreAllMocks();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------
// classifyFailure — the 409-means-two-things split, unit-tested directly
// ---------------------------------------------------------------------------

describe('classifyFailure', () => {
  it('separates the concurrency 409 from the illegal-move 409', () => {
    const cas = classifyFailure(
      409,
      "Document doc-42 is no longer in state 'in_review'. Re-read the document lifecycle and retry.",
    );
    const illegal = classifyFailure(
      409,
      "Cannot 'approve' a document in state 'draft'. Legal actions from 'draft': submit_for_review.",
    );

    expect(cas.kind).toBe('conflict');
    expect(illegal.kind).toBe('invalid');
    expect(cas.message).not.toBe(illegal.message);
  });

  it('treats an outstanding-reviews 409 as invalid, not a concurrency loss', () => {
    const outstanding = classifyFailure(
      409,
      "Cannot 'approve': 2 required review requests still outstanding (alice, bob).",
    );
    expect(outstanding.kind).toBe('invalid');
    expect(outstanding.message).toContain('outstanding');
  });

  it('always produces a non-empty message even with an empty server body', () => {
    for (const status of [400, 403, 409, 500]) {
      expect(classifyFailure(status, '').message.length).toBeGreaterThan(0);
    }
  });
});

// ---------------------------------------------------------------------------
// Loading available actions
// ---------------------------------------------------------------------------

describe('useDocumentLifecycle — available actions', () => {
  it('reflects the server response rather than re-deriving roles', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => getResponse(['approve', 'request_changes'])));

    const { result } = renderLifecycle();
    await waitFor(() => expect(result.current.lifecycle).not.toBeNull());

    expect(result.current.status).toBe('in_review');
    expect(result.current.availableActions).toEqual(['approve', 'request_changes']);
    expect(result.current.can('approve')).toBe(true);
    // The transition table says `reopen` is legal from `approved` only, and
    // owner-only at that. We must not invent it just because it exists.
    expect(result.current.can('reopen')).toBe(false);
  });

  it('gives a bystander no actions when the server grants none', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => getResponse([])));

    const { result } = renderLifecycle();
    await waitFor(() => expect(result.current.lifecycle).not.toBeNull());

    expect(result.current.availableActions).toEqual([]);
    expect(result.current.can('approve')).toBe(false);
  });

  it('updates available actions from the transition response', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (isTransitionCall(url)) {
          return jsonOk({
            lifecycle: view({ status: 'approved', version: 4 }),
            from: 'in_review',
            to: 'approved',
            action: 'approve',
            availableActions: ['reopen'],
          });
        }
        return getResponse(['approve']);
      }),
    );

    const { result } = renderLifecycle();
    await waitFor(() => expect(result.current.availableActions).toEqual(['approve']));

    let outcome!: Awaited<ReturnType<typeof result.current.transition>>;
    await act(async () => {
      outcome = await result.current.transition('approve');
    });

    expect(outcome).toEqual({ ok: true, from: 'in_review', to: 'approved', action: 'approve' });
    expect(result.current.status).toBe('approved');
    expect(result.current.availableActions).toEqual(['reopen']);
    expect(result.current.error).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Refusals
// ---------------------------------------------------------------------------

describe('useDocumentLifecycle — refusals', () => {
  it('surfaces a 403 as a usable message instead of silently doing nothing', async () => {
    const serverMessage =
      "Only the document owner may 'reopen' (approved → draft).";
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        isTransitionCall(url) ? jsonErr(403, serverMessage) : getResponse([]),
      ),
    );

    const { result } = renderLifecycle();
    await waitFor(() => expect(result.current.lifecycle).not.toBeNull());

    let outcome!: Awaited<ReturnType<typeof result.current.transition>>;
    await act(async () => {
      outcome = await result.current.transition('reopen');
    });

    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error('unreachable');
    expect(outcome.error.kind).toBe('forbidden');
    expect(outcome.error.message).toContain('Only the document owner');
    expect(result.current.error?.message).toBe(outcome.error.message);
  });

  it('gives a conflict a DIFFERENT message from a refusal, and re-reads state', async () => {
    const casMessage =
      "Document doc-42 is no longer in state 'in_review'. Re-read the document lifecycle and retry.";
    const forbiddenMessage = "Only the document reviewer may 'approve' (in_review → approved).";

    const fetchMock = vi.fn(async (url: string) => {
      if (isTransitionCall(url)) return jsonErr(409, casMessage);
      return getResponse(['approve']);
    });
    vi.stubGlobal('fetch', fetchMock);

    const { result } = renderLifecycle();
    await waitFor(() => expect(result.current.lifecycle).not.toBeNull());
    const getCallsBefore = fetchMock.mock.calls.filter(
      (c) => !isTransitionCall(c[0] as string),
    ).length;

    let outcome!: Awaited<ReturnType<typeof result.current.transition>>;
    await act(async () => {
      outcome = await result.current.transition('approve');
    });

    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error('unreachable');
    expect(outcome.error.kind).toBe('conflict');
    expect(outcome.error.message).toContain('Someone else changed this document');

    // ...and that message is not the one a plain refusal would produce.
    const asRefusal = classifyFailure(403, forbiddenMessage);
    expect(outcome.error.message).not.toBe(asRefusal.message);
    expect(outcome.error.kind).not.toBe(asRefusal.kind);

    // A conflict means our view is stale, so the hook re-reads.
    await waitFor(() => {
      const getCallsAfter = fetchMock.mock.calls.filter(
        (c) => !isTransitionCall(c[0] as string),
      ).length;
      expect(getCallsAfter).toBeGreaterThan(getCallsBefore);
    });
  });

  it('does not re-read on a plain refusal', async () => {
    const fetchMock = vi.fn(async (url: string) =>
      isTransitionCall(url)
        ? jsonErr(409, "Cannot 'approve' a document in state 'draft'.")
        : getResponse(['submit_for_review']),
    );
    vi.stubGlobal('fetch', fetchMock);

    const { result } = renderLifecycle();
    await waitFor(() => expect(result.current.lifecycle).not.toBeNull());
    const before = fetchMock.mock.calls.length;

    await act(async () => {
      await result.current.transition('approve');
    });

    expect(result.current.error?.kind).toBe('invalid');
    // exactly one extra call: the POST, no refresh
    expect(fetchMock.mock.calls.length).toBe(before + 1);
  });
});

// ---------------------------------------------------------------------------
// Double submit
// ---------------------------------------------------------------------------

describe('useDocumentLifecycle — double submit', () => {
  it('sends one POST when the button is clicked twice in the same tick', async () => {
    let releasePost: (() => void) | null = null;
    const postGate = new Promise<void>((resolve) => { releasePost = resolve; });

    const fetchMock = vi.fn(async (url: string) => {
      if (isTransitionCall(url)) {
        await postGate;
        return jsonOk({
          lifecycle: view({ status: 'approved' }),
          from: 'in_review',
          to: 'approved',
          action: 'approve',
          availableActions: ['reopen'],
        });
      }
      return getResponse(['approve']);
    });
    vi.stubGlobal('fetch', fetchMock);

    const { result } = renderLifecycle();
    await waitFor(() => expect(result.current.lifecycle).not.toBeNull());

    let first!: Promise<Awaited<ReturnType<typeof result.current.transition>>>;
    let second!: Awaited<ReturnType<typeof result.current.transition>>;

    await act(async () => {
      // Both calls happen before any re-render, which is exactly the case a
      // `transitioning` state flag would fail to catch.
      first = result.current.transition('approve');
      second = await result.current.transition('approve');
    });

    expect(second.ok).toBe(false);
    if (second.ok) throw new Error('unreachable');
    expect(second.error.kind).toBe('busy');

    await act(async () => {
      releasePost!();
      await first;
    });

    const posts = fetchMock.mock.calls.filter((c) => isTransitionCall(c[0] as string));
    expect(posts.length).toBe(1);
    // The rejected second click must not have clobbered the error state.
    expect(result.current.error).toBeNull();
    expect(result.current.transitioning).toBe(false);
  });

  it('allows a second transition after the first settles', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (isTransitionCall(url)) return jsonErr(403, 'nope');
      return getResponse(['approve']);
    });
    vi.stubGlobal('fetch', fetchMock);

    const { result } = renderLifecycle();
    await waitFor(() => expect(result.current.lifecycle).not.toBeNull());

    await act(async () => { await result.current.transition('approve'); });
    await act(async () => { await result.current.transition('approve'); });

    const posts = fetchMock.mock.calls.filter((c) => isTransitionCall(c[0] as string));
    expect(posts.length).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// Network failure
// ---------------------------------------------------------------------------

describe('useDocumentLifecycle — network failure', () => {
  it('sets error and resolves rather than throwing when the POST rejects', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (isTransitionCall(url)) throw new TypeError('Failed to fetch');
        return getResponse(['approve']);
      }),
    );

    const { result } = renderLifecycle();
    await waitFor(() => expect(result.current.lifecycle).not.toBeNull());

    let outcome!: Awaited<ReturnType<typeof result.current.transition>>;
    await act(async () => {
      // No rejection: the promise resolves with a failure outcome.
      outcome = await result.current.transition('approve');
    });

    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error('unreachable');
    expect(outcome.error.kind).toBe('network');
    expect(outcome.error.detail).toContain('Failed to fetch');
    expect(result.current.error?.kind).toBe('network');
    expect(result.current.transitioning).toBe(false);
    // Nothing was changed, so the last-known status is untouched.
    expect(result.current.status).toBe('in_review');
  });

  it('sets error when the initial load rejects, and clearError resets it', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('ECONNREFUSED'); }));

    const { result } = renderLifecycle();
    await waitFor(() => expect(result.current.error).not.toBeNull());

    expect(result.current.error?.kind).toBe('network');
    expect(result.current.lifecycle).toBeNull();
    expect(result.current.status).toBe('draft');
    expect(result.current.loading).toBe(false);

    act(() => { result.current.clearError(); });
    expect(result.current.error).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// The server now sends a machine-readable `code`; classification must use it.
// ---------------------------------------------------------------------------
describe('classifyFailure — code beats prose', () => {
  it('separates the three 409s by code, not by wording', () => {
    // Identical prose, identical status. Only the code differs — so a
    // classifier that reads the message cannot tell these apart, which is
    // precisely the bug the server-side codes were added to remove.
    const prose = 'Something about the transition.';
    expect(classifyFailure(409, prose, 'concurrent_modification').kind).toBe('conflict');
    expect(classifyFailure(409, prose, 'illegal_transition').kind).toBe('invalid');
    expect(classifyFailure(409, prose, 'reviews_outstanding').kind).toBe('invalid');
  });

  it('still classifies a server that sends no code, via the wording fallback', () => {
    // Kept so an older server keeps working; delete when none can.
    expect(classifyFailure(409, 'The document is no longer in state draft.').kind).toBe('conflict');
    expect(classifyFailure(409, 'That transition is not allowed.').kind).toBe('invalid');
  });

  it('a code never turns a 403 into something softer', () => {
    expect(classifyFailure(403, 'No established owner.', 'owner_not_established').kind)
      .toBe('forbidden');
  });
});

// ---------------------------------------------------------------------------
// The terminal state, and the pre-lifecycle 'final' claim
// ---------------------------------------------------------------------------

describe('legacyFinalClaim — reconciling the old CRDT status', () => {
  // The case that actually exists in live data: the Y.Doc says 'final' because
  // the old Finalize button wrote it there, and the server has no record of any
  // transition on that document. Nothing migrates it, because nothing can — the
  // value never left the Y.Doc, so no server-side query can even find it. What
  // must NOT happen is either half of the silent option: treating the claim as
  // a status, or dropping it without a word.

  it('reports a claim when the Y.Doc says final and the server has no row', () => {
    const claim = legacyFinalClaim('final', view({ implicit: true, status: 'draft' }));
    expect(claim).toEqual({ unreconciled: true, serverStatus: 'draft' });
  });

  it('does NOT treat the claim as a status', () => {
    // The whole point: 'final' is reported as unreconciled, not as 'finalized'.
    const claim = legacyFinalClaim('final', view({ implicit: true, status: 'draft' }));
    expect(claim!.serverStatus).toBe('draft');
    expect(claim!.serverStatus).not.toBe('finalized');
  });

  it('says nothing once the document has a real lifecycle row', () => {
    // A stale CRDT string on a document the server has an opinion about is not
    // worth a word of UI — the server's answer is simply the answer.
    expect(legacyFinalClaim('final', view({ implicit: false, status: 'approved' }))).toBeNull();
    expect(legacyFinalClaim('final', view({ implicit: false, status: 'finalized' }))).toBeNull();
  });

  it('says nothing for a document that was never marked final', () => {
    expect(legacyFinalClaim('draft', view({ implicit: true }))).toBeNull();
    expect(legacyFinalClaim(undefined, view({ implicit: true }))).toBeNull();
    expect(legacyFinalClaim(null, view({ implicit: true }))).toBeNull();
  });

  it('says nothing before the server has answered at all', () => {
    // No lifecycle yet is "we do not know", not "the server disagrees".
    expect(legacyFinalClaim('final', null)).toBeNull();
  });
});

describe('useDocumentLifecycle — terminal and legacy plumbing', () => {
  it('flags a finalized document as terminal', async () => {
    vi.stubGlobal('fetch', vi.fn(async () =>
      getResponse([], view({ status: 'finalized' })),
    ));
    const { result } = renderLifecycle();
    await waitFor(() => expect(result.current.status).toBe('finalized'));
    expect(result.current.terminal).toBe(true);
    expect(result.current.availableActions).toEqual([]);
  });

  it('does not flag an approved document as terminal', async () => {
    vi.stubGlobal('fetch', vi.fn(async () =>
      getResponse(['reopen', 'finalize'], view({ status: 'approved' })),
    ));
    const { result } = renderLifecycle();
    await waitFor(() => expect(result.current.status).toBe('approved'));
    expect(result.current.terminal).toBe(false);
  });

  it('surfaces the legacy claim through the hook', async () => {
    vi.stubGlobal('fetch', vi.fn(async () =>
      getResponse([], view({ implicit: true, status: 'draft' })),
    ));
    const { result } = renderHook(() =>
      useDocumentLifecycle({
        documentId: DOC_ID,
        idToken: 'tok',
        legacyCrdtStatus: 'final',
      }),
    );
    await waitFor(() => expect(result.current.lifecycle).not.toBeNull());
    expect(result.current.legacyClaim).toEqual({
      unreconciled: true,
      serverStatus: 'draft',
    });
    // And the status the app renders is the SERVER's, not the claim.
    expect(result.current.status).toBe('draft');
  });

  it('has no claim when the page passes no CRDT status', async () => {
    vi.stubGlobal('fetch', vi.fn(async () =>
      getResponse([], view({ implicit: true, status: 'draft' })),
    ));
    const { result } = renderLifecycle();
    await waitFor(() => expect(result.current.lifecycle).not.toBeNull());
    expect(result.current.legacyClaim).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// A 404 on the read is the quiet default, not a banner. platform-api answers
// "Document not found" both when it has no row and when the caller may not
// read the document; the dev gateway's example identities can still open the
// page, so the page must not lead with a red "could not be loaded".
// ---------------------------------------------------------------------------

describe('useDocumentLifecycle — no lifecycle this caller can read (404)', () => {
  it('sets unavailable with no error, no lifecycle and no actions — and does not retry', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonErr(404, 'Document not found'));
    vi.stubGlobal('fetch', fetchMock);
    const { result } = renderLifecycle();
    await waitFor(() => expect(result.current.unavailable).toBe(true));
    expect(result.current.error).toBeNull();
    expect(result.current.lifecycle).toBeNull();
    expect(result.current.availableActions).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('a later 200 clears unavailable', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonErr(404, 'Document not found'))
      .mockResolvedValue(getResponse(['submit_for_review'], view({ status: 'draft' })));
    vi.stubGlobal('fetch', fetchMock);
    const { result } = renderLifecycle();
    await waitFor(() => expect(result.current.unavailable).toBe(true));
    await act(async () => { await result.current.refresh(); });
    expect(result.current.unavailable).toBe(false);
    expect(result.current.lifecycle?.status).toBe('draft');
    expect(result.current.availableActions).toEqual(['submit_for_review']);
  });

  it('a 500 is still an error (a read that retries), not unavailable', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonErr(500, 'boom')));
    const { result } = renderLifecycle();
    await waitFor(() => expect(result.current.error).not.toBeNull());
    expect(result.current.unavailable).toBe(false);
    expect(result.current.error?.lead).toBe('The document status could not be loaded.');
  });
});
