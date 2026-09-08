/**
 * @vitest-environment jsdom
 */
// The surface's two obligations.
//
//  1. A decision that CAN be answered offers the real verdicts and dispatches
//     them to the real endpoint.
//  2. A decision that CANNOT be answered offers no answer control of any kind
//     — no composer, no send button — and says where to go instead. A control
//     that appears to dispatch an answer and does not is worse than no
//     control, and this is where that is enforced end to end rather than only
//     in the model.
//
//  3. A lane that cannot report says so, instead of drawing an empty state
//     that reads as "you are all clear".

import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import InboxPage from '../InboxPage';
import type { ActivityEvent } from '../../../hooks/useActivityBus';
import type { MacroCalloutInput } from '../../../hooks/useInboxItems';

const AGENT_CALLOUT: MacroCalloutInput = {
  documentId: 'doc-1',
  payload: {
    id: 'h-1',
    question: 'Should I proceed with the destructive migration?',
    context: 'About to drop 3 columns from `orders`',
    askedBy: 'schema-agent',
  },
};

const REVIEW_REQUEST = {
  documentId: 'doc-1',
  requestKey: '_doc:u-me',
  state: 'pending',
  required: true,
  requestedByName: 'Ana Ruiz',
  note: 'Can we ship Thursday?',
  createdAt: new Date(Date.now() - 3_600_000).toISOString(),
};

/** A mirrored `macro:hitl` row, as `GET /api/items/mine` returns one. */
const HITL_ROW = {
  itemId: 'hitl-9',
  sectionKey: 'doc-1:_macro',
  sectionId: '_macro',
  documentId: 'doc-1',
  category: 'hitl',
  status: 'pending',
  text: 'Should I drop the legacy columns?',
  assigneeId: 'u-me',
  createdAt: new Date(Date.now() - 600_000).toISOString(),
};

/** Routes the two GETs the hook makes; records every call for assertions. */
function stubFetch(over: { requests?: unknown[]; items?: unknown[] } = {}) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const impl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    if (url.includes('/api/reviews/mine')) {
      return new Response(JSON.stringify({ requests: over.requests ?? [] }), { status: 200 });
    }
    if (url.includes('/api/items/mine')) {
      return new Response(JSON.stringify({ items: over.items ?? [] }), { status: 200 });
    }
    // The PATCH.
    return new Response(JSON.stringify({ request: {} }), { status: 200 });
  });
  vi.stubGlobal('fetch', impl);
  return calls;
}

function mount(
  activityEvents: ActivityEvent[] = [],
  macroCallouts: MacroCalloutInput[] = [],
) {
  return render(
    <MemoryRouter>
      <InboxPage
        idToken="token"
        userId="u-me"
        displayName="Eve Thompson"
        activityEvents={activityEvents}
        documentTitles={{ 'doc-1': 'Q3 Launch Plan' }}
        macroCallouts={macroCallouts}
      />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.useRealTimers();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('InboxPage — a person’s decision', () => {
  it('shows the question, who is waiting, and that it is blocking', async () => {
    stubFetch({ requests: [REVIEW_REQUEST] });
    mount();

    expect(await screen.findByText('Can we ship Thursday?')).toBeTruthy();
    expect(screen.getByText(/Ana Ruiz asked/)).toBeTruthy();
    expect(screen.getByText(/blocks approval of this document/)).toBeTruthy();
  });

  it('dispatches the verdict the endpoint actually accepts', async () => {
    const calls = stubFetch({ requests: [REVIEW_REQUEST] });
    mount();

    await screen.findByText('Can we ship Thursday?');
    await userEvent.click(screen.getByRole('button', { name: 'Approve' }));

    await waitFor(() => {
      const patch = calls.find((c) => c.init?.method === 'PATCH');
      expect(patch).toBeTruthy();
      // The requestKey contains its own colon (`<scope>:<reviewerId>`), so a
      // naive split on ':' would address the wrong row — or none.
      expect(patch!.url).toContain('/api/documents/doc-1/review-requests/_doc%3Au-me');
      expect(JSON.parse(String(patch!.init!.body))).toEqual({ state: 'approved' });
    });
  });

  it('keeps the card and says why when the write fails', async () => {
    stubFetch({ requests: [REVIEW_REQUEST] });
    // Let the two loads succeed, then fail the PATCH.
    const original = globalThis.fetch as typeof fetch;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'PATCH') {
        return new Response(JSON.stringify({ error: 'You are not the addressed reviewer' }), { status: 403 });
      }
      return original(input, init);
    }));

    mount();
    await screen.findByText('Can we ship Thursday?');
    await userEvent.click(screen.getByRole('button', { name: 'Approve' }));

    expect(await screen.findByText('You are not the addressed reviewer')).toBeTruthy();
    // Still there: nothing was recorded, so nothing may look recorded.
    expect(screen.getByText('Can we ship Thursday?')).toBeTruthy();
  });
});

describe('InboxPage — an agent’s callout, which cannot be answered from here', () => {
  it('shows the question and what the agent was doing', async () => {
    stubFetch();
    mount([], [AGENT_CALLOUT]);

    expect(
      await screen.findByText('Should I proceed with the destructive migration?'),
    ).toBeTruthy();
    expect(screen.getByText('About to drop 3 columns from `orders`')).toBeTruthy();
    expect(screen.getByText('agent waiting')).toBeTruthy();
  });

  // THE assertion. The callout's payload lives in a Y.Doc and there is no
  // write path to it from a surface that has not opened the page. So there is
  // no composer and no send button — not a disabled one, none — and the only
  // affordance is the one that actually works.
  it('offers no answer control at all, only a way to the source', async () => {
    stubFetch();
    const { container } = mount([], [AGENT_CALLOUT]);

    await screen.findByText('Should I proceed with the destructive migration?');

    expect(container.querySelector('textarea')).toBeNull();
    expect(screen.queryByRole('button', { name: /send answer/i })).toBeNull();
    // The name is the visible label PLUS the document, because a queue can
    // hold a dozen of these and "Answer in document" alone names none of them.
    // The visible text stays a prefix so voice control still matches it.
    expect(screen.getByRole('button', { name: /^Answer in document/ })).toBeTruthy();
  });

  it('says the agent stopped waiting once the callout has expired', async () => {
    stubFetch();
    mount(
      [],
      [
        {
          ...AGENT_CALLOUT,
          payload: {
            ...AGENT_CALLOUT.payload,
            expiresAt: new Date(Date.now() - 60_000).toISOString(),
          },
        },
      ],
    );

    expect(await screen.findByText(/the agent stopped waiting/)).toBeTruthy();
  });

  it('ranks a blocking agent callout above an advisory human request', async () => {
    stubFetch({ requests: [{ ...REVIEW_REQUEST, required: false, note: 'Advisory read' }] });
    mount([], [AGENT_CALLOUT]);

    await screen.findByText('Advisory read');
    const cards = screen.getAllByText(
      /Should I proceed with the destructive migration\?|Advisory read/,
    );
    expect(cards[0].textContent).toContain('Should I proceed');
  });
});

describe('InboxPage — the task lane, now that it can report', () => {
  // The lane is genuinely queryable: assignments carry `assigneeId` and
  // /api/items/mine is keyed on it. So an empty answer is allowed to read as
  // "nothing assigned" — but ONLY because the query answered.
  it('shows a real empty state when the query answered and returned nothing', async () => {
    stubFetch({ items: [] });
    mount();

    expect(await screen.findByTestId('inbox-tasks-empty')).toBeTruthy();
    expect(screen.queryByText(/could not be listed/)).toBeNull();
  });

  it('lists an item assigned to me in a document I do not have open', async () => {
    stubFetch({
      items: [
        {
          itemId: 'item-1',
          documentId: 'doc-1',
          sectionId: 'sec-1',
          text: 'Confirm the launch date with legal',
          status: 'open',
          assignee: 'Eve Thompson',
          assigneeId: 'u-me',
          createdAt: new Date().toISOString(),
        },
      ],
    });
    mount();

    expect(await screen.findByText('Confirm the launch date with legal')).toBeTruthy();
    expect(screen.queryByTestId('inbox-tasks-empty')).toBeNull();
  });

  // The failure this whole surface is built to avoid, in the one form it can
  // still take: a query that did not answer must not be drawn as zero.
  it('says the lane could not report when the items query fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes('/api/items/mine')) {
        return new Response(JSON.stringify({ error: 'items index missing' }), { status: 500 });
      }
      return new Response(JSON.stringify({ requests: [] }), { status: 200 });
    }));
    mount();

    expect(await screen.findByText(/could not be listed/)).toBeTruthy();
    expect(screen.queryByTestId('inbox-tasks-empty')).toBeNull();
  });
});

describe('InboxPage — the lanes that cannot report', () => {

  it('labels the mention lane with its horizon instead of implying completeness', async () => {
    stubFetch();
    mount();

    expect(
      await screen.findByText(/the activity stream keeps the last 200 events/),
    ).toBeTruthy();
  });

  it('reports a failed load instead of rendering it as an empty inbox', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes('/api/reviews/mine')) {
        return new Response(JSON.stringify({ error: 'upstream down' }), { status: 502 });
      }
      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    }));
    mount();

    expect(await screen.findByText(/upstream down/)).toBeTruthy();
  });
});

describe('InboxPage — mentions come from the activity stream, with no fetch', () => {
  it('lists a mention of me in a document I do not have open', async () => {
    stubFetch();
    mount([
      {
        id: 'e1',
        eventType: 'doc.mention',
        timestamp: new Date().toISOString(),
        source: 'remote',
        userId: 'u-ana',
        displayName: 'Ana Ruiz',
        detail: {
          documentId: 'doc-1',
          documentTitle: 'Q3 Launch Plan',
          mentionedNames: ['Eve Thompson'],
          commentText: 'could you look at the rollout order?',
          authorName: 'Ana Ruiz',
        },
      },
    ]);

    expect(await screen.findByText('could you look at the rollout order?')).toBeTruthy();
    expect(screen.getByText(/Ana Ruiz mentioned you/)).toBeTruthy();
  });
});

describe('InboxPage — an agent callout reached through its mirror row', () => {
  it('offers a prose composer and posts it to the answer endpoint', async () => {
    const calls = stubFetch({ items: [HITL_ROW] });
    mount();

    expect(await screen.findByText('Should I drop the legacy columns?')).toBeTruthy();

    const box = screen.getByPlaceholderText(/Answer the agent/);
    await userEvent.type(box, 'yes, drop them');
    await userEvent.click(screen.getByRole('button', { name: 'Send answer' }));

    await waitFor(() => {
      const post = calls.find((c) => c.init?.method === 'POST');
      expect(post).toBeTruthy();
      // The sentinel section, the row's own id, and the answer verbatim.
      expect(post!.url).toContain('/sections/_macro/items/hitl-9/answer');
      expect(JSON.parse(String(post!.init!.body))).toEqual({ answer: 'yes, drop them' });
    });
  });

  it('draws NO named choices, because the row never carried any', async () => {
    stubFetch({ items: [HITL_ROW] });
    mount();

    await screen.findByText('Should I drop the legacy columns?');
    // Whatever the callout declared in the document body, the row does not
    // know it — so inventing buttons here would be inventing the ask.
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reject' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Send answer' })).toBeTruthy();
  });

  it('keeps the row and says why when the endpoint refuses', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/reviews/mine')) {
          return new Response(JSON.stringify({ requests: [] }), { status: 200 });
        }
        if (url.includes('/api/items/mine')) {
          return new Response(JSON.stringify({ items: [HITL_ROW] }), { status: 200 });
        }
        if (init?.method === 'POST') {
          return new Response(
            JSON.stringify({ error: 'Only the person this callout is addressed to may answer it' }),
            { status: 403 },
          );
        }
        return new Response('{}', { status: 200 });
      }),
    );
    mount();

    await screen.findByText('Should I drop the legacy columns?');
    await userEvent.type(screen.getByPlaceholderText(/Answer the agent/), 'go ahead');
    await userEvent.click(screen.getByRole('button', { name: 'Send answer' }));

    expect(
      await screen.findByText(/Only the person this callout is addressed to may answer it/),
    ).toBeTruthy();
    // Still there. A refusal must not look like a success.
    expect(screen.getByText('Should I drop the legacy columns?')).toBeTruthy();
  });

  it('does not put the mirrored callout in the action-items lane', async () => {
    stubFetch({ items: [HITL_ROW] });
    mount();

    await screen.findByText('Should I drop the legacy columns?');
    // Acknowledging is not answering: a callout drawn as a task would retire
    // the row for the person and leave the agent parked.
    expect(screen.queryByRole('button', { name: /Acknowledge/ })).toBeNull();
    expect(screen.getByTestId('inbox-tasks-empty')).toBeTruthy();
  });
});
