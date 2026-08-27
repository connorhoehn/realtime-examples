// Pins the one thing this panel got wrong the first time.
//
// A remark about the document as a whole — "update this document to have a
// different header" — has no section, so the capture path files it as UNPLACED
// by construction. The first version of this panel gave unplaced remarks a
// section picker and a dismiss button and nothing else, which meant the single
// example the feature was asked for could not be actioned at all: the only
// proposal shape that can change a header (`meta.title`) was reachable only from
// a remark that had already been attached to a section it does not belong to.
//
// So: every remark can be drafted, placed or not. If this file goes green with
// the draft button removed from the unplaced branch, it is not testing anything.

import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

import WorkItemsPanel from '../WorkItemsPanel';
import type { WorkItem } from '../../../hooks/useWorkItems';

const propose = vi.fn();
const accept = vi.fn();
const reject = vi.fn();
const reattach = vi.fn();

let items: WorkItem[] = [];

vi.mock('../../../hooks/useWorkItems', async () => {
  const actual = await vi.importActual<typeof import('../../../hooks/useWorkItems')>(
    '../../../hooks/useWorkItems',
  );
  return {
    ...actual,
    useWorkItems: () => ({
      items,
      inbox: items.filter((i) => i.sectionId === '_inbox'),
      loading: false,
      error: null,
      refresh: vi.fn(),
      propose,
      accept,
      reject,
      reattach,
      confirmAttachment: vi.fn(),
    }),
  };
});

const SECTIONS = [
  { id: 'sec-a', title: 'Executive Summary' },
  { id: 'sec-b', title: 'Action Items' },
];

function panel() {
  return render(
    <WorkItemsPanel
      documentId="doc-1"
      idToken="t"
      ydoc={null}
      sections={SECTIONS}
    />,
  );
}

function unplacedItem(overrides: Partial<WorkItem> = {}): WorkItem {
  return {
    itemId: 'ITEM1',
    documentId: 'doc-1',
    sectionId: '_inbox',
    text: 'Update this document to have a different header',
    utterance: 'Update this document to have a different header',
    attachState: 'inbox',
    confidenceTier: 'low',
    proposalStatus: 'none',
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  items = [];
});

describe('WorkItemsPanel', () => {
  it('offers to draft a change for an UNPLACED remark — the header case', () => {
    items = [unplacedItem()];
    panel();

    const button = screen.getByTestId('work-item-ITEM1-propose');
    fireEvent.click(button);
    expect(propose).toHaveBeenCalledWith('ITEM1');
  });

  it('still offers to file an unplaced remark under a section', () => {
    items = [unplacedItem()];
    panel();

    fireEvent.change(screen.getByTestId('work-item-ITEM1-file-under'), {
      target: { value: 'sec-b' },
    });
    expect(reattach).toHaveBeenCalledWith('ITEM1', 'sec-b');
  });

  it('offers to draft a change for a PLACED remark too', () => {
    items = [
      unplacedItem({ itemId: 'ITEM2', sectionId: 'sec-a', attachState: 'attached', confidenceTier: 'high' }),
    ];
    panel();

    fireEvent.click(screen.getByTestId('work-item-ITEM2-propose'));
    expect(propose).toHaveBeenCalledWith('ITEM2');
  });

  it('shows a drafted proposal for an unplaced remark as a decision, not as inbox clutter', () => {
    items = [
      unplacedItem({
        proposalStatus: 'ready',
        proposal: {
          kind: 'field',
          proposalId: 'p1',
          change: { path: 'meta.title', from: 'Q2 Planning', to: 'Q3 Planning' },
          rationale: 'the speaker named the new header',
        },
      }),
    ];
    panel();

    expect(screen.getByTestId('proposal-ITEM1')).toBeTruthy();
    // Its target must read as the document header, not as a section.
    expect(screen.getByText('Document title')).toBeTruthy();
    // And it must not ALSO render as a pending remark.
    expect(screen.queryByTestId('work-item-ITEM1-propose')).toBeNull();
  });

  it('surfaces a drafting failure on the card rather than swallowing it', () => {
    items = [
      unplacedItem({
        proposalStatus: 'failed',
        proposalError: 'the claude-code provider could not be reached: Not logged in',
      }),
    ];
    panel();

    expect(
      screen.getByTestId('work-item-ITEM1-draft-error').textContent,
    ).toContain('Not logged in');
  });
});
