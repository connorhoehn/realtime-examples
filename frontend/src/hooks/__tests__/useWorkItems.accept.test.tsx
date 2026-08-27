// The property this whole feature exists to guarantee: ACCEPT CHANGES THE
// DOCUMENT.
//
// This repo already shipped a proposals queue whose "promote" button records a
// decision and applies nothing (DocTypeProposalsPage), so its accepted rows are
// indistinguishable from its pending ones except by a status string that
// corresponds to nothing in the world. Everything below asserts against a REAL
// Y.Doc, never against the boolean `accept` hands back — a test that trusts the
// return value would pass just as happily against that broken button.
//
// The pieces either side of this were already covered: applyFieldChange and
// stageProseProposal have their own suites, and the receipt endpoint has its
// own. What was untested is the WIRING — that accept actually calls them, in the
// right order, and only posts the receipt after the mutation landed. That is
// exactly where a feature like this dies quietly.

import { renderHook, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as Y from 'yjs';

import { useWorkItems, type WorkItem } from '../useWorkItems';

// The transcript bus is the OTHER half of the hook and has its own contract; a
// live subscription here would just be noise.
vi.mock('@connorhoehn/realtime-modules/client/voice', () => ({
  subscribeTranscripts: () => () => {},
}));

const HEADER_ITEM: WorkItem = {
  itemId: 'ITEM1',
  documentId: 'doc-1',
  sectionId: '_inbox',
  text: 'Update this document to have a different header',
  utterance: 'Update this document to have a different header',
  attachState: 'inbox',
  confidenceTier: 'low',
  proposalStatus: 'ready',
  proposal: {
    kind: 'field',
    proposalId: 'p1',
    change: { path: 'meta.title', from: 'Q2 Sprint Planning', to: 'Q3 Sprint Planning' },
  },
  createdAt: new Date().toISOString(),
};

const PROSE_ITEM: WorkItem = {
  ...HEADER_ITEM,
  itemId: 'ITEM2',
  sectionId: 'sec-a',
  attachState: 'attached',
  proposal: {
    kind: 'prose',
    proposalId: 'p2',
    sectionId: 'sec-a',
    edits: [{ anchorQuote: 'Tuesday', replacement: 'Thursday' }],
  },
};

/** Requests the hook made, so we can assert on what was posted AND what wasn't. */
let posted: Array<{ path: string; body: unknown }>;
let receiptStatus: number;
let listed: WorkItem[];

function installFetch() {
  posted = [];
  receiptStatus = 200;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = String(url);
      if (init?.method === 'POST') {
        posted.push({ path, body: JSON.parse(String(init.body)) });
        if (path.endsWith('/applied') && receiptStatus !== 200) {
          return {
            ok: false,
            status: receiptStatus,
            json: async () => ({ error: 'receipt.wrote does not match the proposed value' }),
          };
        }
        return { ok: true, status: 200, json: async () => ({ item: {} }) };
      }
      return { ok: true, status: 200, json: async () => ({ items: listed }) };
    }),
  );
}

function mount(ydoc: Y.Doc | null) {
  return renderHook(() =>
    useWorkItems({
      documentId: 'doc-1',
      idToken: 'token',
      ydoc,
      sections: [{ id: 'sec-a', title: 'Executive Summary' }],
      enabled: false,
    }),
  );
}

/** Wait for the mount-time refresh so `items` is populated. */
async function settled(rerender: () => void) {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    rerender();
  });
}

beforeEach(() => {
  listed = [];
  installFetch();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('useWorkItems.accept', () => {
  it('WRITES THE HEADER into the Y.Doc — the operator\'s own example', async () => {
    const ydoc = new Y.Doc();
    ydoc.getMap('meta').set('title', 'Q2 Sprint Planning');
    listed = [HEADER_ITEM];

    const { result, rerender } = mount(ydoc);
    await settled(rerender);

    let outcome!: { ok: boolean; message?: string };
    await act(async () => {
      outcome = await result.current.accept('ITEM1');
    });

    // The document, not the flag.
    expect(ydoc.getMap('meta').get('title')).toBe('Q3 Sprint Planning');
    expect(outcome.ok).toBe(true);
  });

  it('posts a receipt that names what it observed and what it wrote — AFTER the write', async () => {
    const ydoc = new Y.Doc();
    ydoc.getMap('meta').set('title', 'Q2 Sprint Planning');
    listed = [HEADER_ITEM];

    const { result, rerender } = mount(ydoc);
    await settled(rerender);
    await act(async () => {
      await result.current.accept('ITEM1');
    });

    const receipt = posted.find((p) => p.path.includes('/applied'));
    expect(receipt).toBeDefined();
    expect((receipt!.body as { receipt: Record<string, unknown> }).receipt).toEqual({
      observedFrom: 'Q2 Sprint Planning',
      wrote: 'Q3 Sprint Planning',
    });
  });

  it('REFUSES a stale header and leaves the document alone', async () => {
    const ydoc = new Y.Doc();
    // Someone renamed it between the draft and the accept.
    ydoc.getMap('meta').set('title', 'Q2 Sprint Planning (final)');
    listed = [HEADER_ITEM];

    const { result, rerender } = mount(ydoc);
    await settled(rerender);

    let outcome!: { ok: boolean; message?: string; stale?: { expected: unknown; actual: unknown } };
    await act(async () => {
      outcome = await result.current.accept('ITEM1');
    });

    expect(outcome.ok).toBe(false);
    expect(outcome.stale).toEqual({
      expected: 'Q2 Sprint Planning',
      actual: 'Q2 Sprint Planning (final)',
    });
    // Untouched. Yjs would have converged on a blind write perfectly happily;
    // consistency is not the same thing as not destroying someone's edit.
    expect(ydoc.getMap('meta').get('title')).toBe('Q2 Sprint Planning (final)');
    // And nothing was recorded as applied.
    expect(posted.some((p) => p.path.includes('/applied'))).toBe(false);
  });

  it('refuses a prose proposal whose section has no mounted editor, and says so', async () => {
    const ydoc = new Y.Doc();
    listed = [PROSE_ITEM];

    const { result, rerender } = mount(ydoc);
    await settled(rerender);

    let outcome!: { ok: boolean; message?: string };
    await act(async () => {
      outcome = await result.current.accept('ITEM2');
    });

    expect(outcome.ok).toBe(false);
    // There is no server-side Y.Doc, so an unmounted section is a real,
    // first-class outcome — not something to swallow and call success.
    expect(outcome.message).toContain('sec-a');
    expect(posted.some((p) => p.path.includes('/applied'))).toBe(false);
  });

  it('does not claim success when the document changed but the receipt was refused', async () => {
    const ydoc = new Y.Doc();
    ydoc.getMap('meta').set('title', 'Q2 Sprint Planning');
    listed = [HEADER_ITEM];
    receiptStatus = 409;

    const { result, rerender } = mount(ydoc);
    await settled(rerender);

    let outcome!: { ok: boolean; message?: string };
    await act(async () => {
      outcome = await result.current.accept('ITEM1');
    });

    expect(outcome.ok).toBe(false);
    // The mutation is real and must not be denied; the ledger is what failed.
    expect(outcome.message).toContain('The document was changed');
    expect(ydoc.getMap('meta').get('title')).toBe('Q3 Sprint Planning');
  });
});
