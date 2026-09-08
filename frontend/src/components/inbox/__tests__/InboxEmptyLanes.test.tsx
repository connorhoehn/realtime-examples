// An empty lane earns a full explanatory panel only when the whole inbox is
// empty.
//
// Measured in the browser on a 1728x876 viewport with a single item waiting:
// the two empty lanes above it pushed that item's own "Open document" button
// to y=843, its bottom below the fold. The only action on the page sat behind
// two announcements of absence.

import { describe, expect, it, vi, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import InboxPage from '../InboxPage';

function stubFetch(over: { requests?: unknown[]; items?: unknown[] } = {}) {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/api/reviews/mine')) {
      return new Response(JSON.stringify({ requests: over.requests ?? [] }), { status: 200 });
    }
    if (url.includes('/api/items/mine')) {
      return new Response(JSON.stringify({ items: over.items ?? [] }), { status: 200 });
    }
    return new Response(JSON.stringify({}), { status: 200 });
  }));
}

const TASK = {
  itemId: 'i-1',
  documentId: 'doc-1',
  sectionId: 's-1',
  text: 'Send the release notes',
  status: 'pending',
  assigneeId: 'u-me',
  createdAt: new Date().toISOString(),
};

function mount() {
  return render(
    <MemoryRouter>
      <InboxPage
        idToken="token"
        userId="u-me"
        displayName="Eve Thompson"
        activityEvents={[]}
        documentTitles={{ 'doc-1': 'Q3 Launch Plan' }}
      />
    </MemoryRouter>,
  );
}

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('inbox empty lanes', () => {
  it('explains every lane when the whole inbox is empty', async () => {
    // Someone's first look at a surface they have never used. The body copy is
    // the only thing that says what the lane is for, and it earns the space.
    stubFetch();
    mount();
    expect((await screen.findByTestId('inbox-decisions-empty')).textContent)
      .toMatch(/appear here/i);
    expect(screen.getByTestId('inbox-tasks-empty').textContent).toMatch(/appear here/i);
  });

  it('collapses the other lanes to one line once something is waiting', async () => {
    stubFetch({ items: [TASK] });
    mount();
    // The item is there...
    expect(await screen.findByText('Send the release notes')).toBeTruthy();

    // ...and the empty lanes still SAY they are empty — a lane that vanishes is
    // worse than one that says "none" — without the paragraph that was pushing
    // the real item off the screen.
    const decisions = screen.getByTestId('inbox-decisions-empty');
    expect(decisions.textContent).toBe('No decisions waiting');
    expect(decisions.textContent).not.toMatch(/appear here/i);

    const mentions = screen.getByTestId('inbox-mentions-empty');
    expect(mentions.textContent).toBe('No recent mentions');
  });
});
