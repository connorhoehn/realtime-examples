/**
 * @vitest-environment jsdom
 */
// What a checklist looks like from outside the document.
//
// The projection itself is visible on screen; what is not is what happens when
// the row and the body disagree, which is the whole reason this hook exists.
// The rule is simpler than the callout mirror's — the body wins every field,
// every time — and the cases below are the ones where "every" has an edge:
// a row somebody acknowledged, a row that is already right, and a write that
// failed and must not be remembered as done.

import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useActionItemMirror } from '../useActionItemMirror';
import type { ActionItemMirrorRow } from '@connorhoehn/ui-components/diagram';

function row(over: Partial<ActionItemMirrorRow> = {}): ActionItemMirrorRow {
  return {
    itemId: 'item-1',
    text: 'ship the picker',
    assigneeId: 'dev-bob',
    category: 'action-item',
    dueDate: null,
    done: false,
    ...over,
  };
}

interface Call {
  url: string;
  method: string;
  body: Record<string, unknown> | undefined;
}

/** Routes every request this hook can make; `routes` overrides one by pattern. */
function stubFetch(routes: Array<[RegExp, () => Response]> = []) {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({
        url,
        method: init?.method ?? 'GET',
        body: init?.body
          ? (JSON.parse(String(init.body)) as Record<string, unknown>)
          : undefined,
      });
      for (const [pattern, respond] of routes) {
        if (pattern.test(`${init?.method ?? 'GET'} ${url}`)) return respond();
      }
      // The default create: nothing was there, so it made one.
      return new Response(JSON.stringify({ item: {} }), { status: 201 });
    }),
  );
  return calls;
}

const existing = (over: Record<string, unknown>) => () =>
  new Response(
    JSON.stringify({
      item: {
        itemId: 'item-1',
        text: 'ship the picker',
        assigneeId: 'dev-bob',
        dueDate: null,
        status: 'pending',
        ...over,
      },
    }),
    { status: 200 },
  );

const mount = () =>
  renderHook(() => useActionItemMirror({ documentId: 'doc-1', idToken: 'tok' }));

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('projecting an item', () => {
  it('writes the row with the identity and a category that is not a callout', async () => {
    const calls = stubFetch();
    const { result } = mount();
    act(() => result.current.projectItem(row()));

    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]!.method).toBe('POST');
    expect(calls[0]!.url).toContain('/sections/_macro/items');
    expect(calls[0]!.body).toMatchObject({
      itemId: 'item-1',
      text: 'ship the picker',
      // The query is keyed on the auth subject, never a display name.
      assigneeId: 'dev-bob',
      // A `hitl` category would land this in the decisions lane with an
      // Acknowledge button, which retires the row without answering anything.
      category: 'action-item',
    });
  });

  it('says nothing at all without a token', async () => {
    const calls = stubFetch();
    const { result } = renderHook(() =>
      useActionItemMirror({ documentId: 'doc-1', idToken: null }),
    );
    act(() => result.current.projectItem(row()));
    await new Promise((r) => setTimeout(r, 10));
    expect(calls).toHaveLength(0);
  });

  it('writes once for a row that has not changed, however many times it is reported', async () => {
    const calls = stubFetch();
    const { result } = mount();
    // The seam fires on the BODY, so every transaction reports every item —
    // and every open tab reports it too.
    act(() => {
      result.current.projectItem(row());
      result.current.projectItem(row());
    });
    await waitFor(() => expect(calls).toHaveLength(1));
  });

  it('corrects a row that drifted from the body', async () => {
    const calls = stubFetch([[/POST/, existing({ assigneeId: 'dev-ana' })]]);
    const { result } = mount();
    act(() => result.current.projectItem(row()));

    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1]!.method).toBe('PATCH');
    // The body owns the ask: an item reassigned while this tab was shut would
    // otherwise sit in the old person's inbox forever.
    expect(calls[1]!.body).toMatchObject({ assigneeId: 'dev-bob' });
  });

  it('leaves a row alone when it already agrees', async () => {
    const calls = stubFetch([[/POST/, existing({})]]);
    const { result } = mount();
    act(() => result.current.projectItem(row()));
    await waitFor(() => expect(calls).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 10));
    expect(calls).toHaveLength(1);
  });

  it('carries a deadline out, and treats a cleared one as no deadline', async () => {
    const calls = stubFetch([[/POST/, existing({})]]);
    const { result } = mount();
    act(() => result.current.projectItem(row({ dueDate: '2026-09-10' })));

    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1]!.body).toMatchObject({ dueDate: '2026-09-10' });

    // A row that HAS had a date reads back `''` once it is cleared, because
    // absent is not a value the wire carries. Reading that as a deadline of
    // its own would report drift against a body that agrees.
    const cleared = stubFetch([[/POST/, existing({ dueDate: '' })]]);
    const second = mount();
    act(() => second.result.current.projectItem(row()));
    await waitFor(() => expect(cleared).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 10));
    expect(cleared).toHaveLength(1);
  });

  it('carries a tick through, so finished work leaves the inbox', async () => {
    const calls = stubFetch([[/POST/, existing({})]]);
    const { result } = mount();
    act(() => result.current.projectItem(row({ done: true })));

    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1]!.body).toMatchObject({ status: 'done' });
  });

  it('never un-acknowledges a row on the reader’s behalf', async () => {
    const calls = stubFetch([[/POST/, existing({ status: 'acked', text: 'stale' })]]);
    const { result } = mount();
    act(() => result.current.projectItem(row()));

    await waitFor(() => expect(calls).toHaveLength(2));
    // The text is the body's to correct; "seen" is the person's own act, and
    // writing `pending` back over it would make the inbox nag them again.
    expect(calls[1]!.body).toMatchObject({ text: 'ship the picker' });
    expect(calls[1]!.body).not.toHaveProperty('status');
  });

  it('retries after a failure instead of remembering it as done', async () => {
    let fail = true;
    const calls = stubFetch([
      [
        /POST/,
        () =>
          fail
            ? new Response(JSON.stringify({ error: 'nope' }), { status: 500 })
            : new Response(JSON.stringify({ item: {} }), { status: 201 }),
      ],
    ]);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { result } = mount();

    act(() => result.current.projectItem(row()));
    await waitFor(() => expect(warn).toHaveBeenCalled());

    // A projection that failed must not be remembered, or the item stays
    // invisible to the person it was given to until somebody edits it again.
    fail = false;
    act(() => result.current.projectItem(row()));
    await waitFor(() => expect(calls).toHaveLength(2));
    warn.mockRestore();
  });
});
