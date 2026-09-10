// An empty lane always says what it is for — but in a compact block, never
// the full 220px `EmptyState`.
//
// Measured in the browser on a 1728x876 viewport with a single item waiting:
// two full-size empty lanes above it pushed that item's own "Open document"
// button to y=843, its bottom below the fold. The only action on the page sat
// behind two announcements of absence. The first fix collapsed the other lanes
// to a bare grey line, which read as unstyled; the lanes are now `InboxSection`
// groups whose empty state is `EmptyState size="sm"` — glyph, one line, hint —
// so every lane explains itself and three of them still fit above the fold.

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
    // the only thing that says what the lane is for.
    stubFetch();
    mount();
    expect((await screen.findByTestId('inbox-decisions-empty')).textContent)
      .toMatch(/appear here/i);
    expect(screen.getByTestId('inbox-tasks-empty').textContent).toMatch(/appear here/i);
    expect(screen.getByTestId('inbox-mentions-empty').textContent).toMatch(/recent mentions only/i);
    // Every lane is a landmark with a heading and a zero count.
    expect(screen.getByRole('region', { name: 'Decisions' })).toBeTruthy();
    expect(screen.getByLabelText('0 in Decisions')).toBeTruthy();
    expect(screen.getByTestId('inbox-total').textContent).toBe('Nothing waiting');
  });

  it('keeps the other lanes, compact, once something is waiting', async () => {
    stubFetch({ items: [TASK] });
    mount();
    // The item is there, as a row of its lane...
    expect(await screen.findByText('Send the release notes')).toBeTruthy();
    expect(screen.getByLabelText('1 in Action items')).toBeTruthy();
    expect(screen.getByTestId('inbox-total').textContent).toBe('1 waiting');

    // ...and the empty lanes still SAY they are empty — a lane that vanishes is
    // worse than one that says "none" — in the small block, not the 220px one.
    const decisions = screen.getByTestId('inbox-decisions-empty');
    expect(decisions.textContent).toMatch(/No decisions waiting/);
    expect(decisions.className).not.toMatch(/min-h-\[220px\]/);

    const mentions = screen.getByTestId('inbox-mentions-empty');
    expect(mentions.textContent).toMatch(/No recent mentions/);
    expect(mentions.className).not.toMatch(/min-h-\[220px\]/);
  });
});
