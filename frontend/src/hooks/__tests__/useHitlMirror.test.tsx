/**
 * @vitest-environment jsdom
 */
// The convergence rules, which are the only part of the mirror that cannot be
// checked by looking at the screen.
//
// Two stores, no transaction between them, so the interesting cases are all
// disagreements: an answer written in the page that the queue refused, an
// answer given in the queue while the page was shut, and a body that already
// says something else. `HITL_CONVERGENCE` in ui-components states the rule;
// this pins the behaviour to it.

import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { IdentityProvider } from '../../contexts/IdentityContext';
import { useHitlMirror, type HitlEditorLike } from '../useHitlMirror';
import type { HitlCallout } from '@connorhoehn/ui-components/diagram';
import type { GatewayMessage } from '../../types/gateway';

function callout(over: Partial<HitlCallout> = {}): HitlCallout {
  return {
    id: 'hitl-9',
    question: 'Should I drop the legacy columns?',
    context: '',
    askedBy: 'schema-agent',
    assignee: 'dev-alice',
    blocks: '',
    expiresAt: null,
    options: [],
    answer: null,
    answeredBy: '',
    answeredAt: '',
    ...over,
  };
}

interface Call {
  url: string;
  method: string;
  body: unknown;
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
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      for (const [pattern, respond] of routes) {
        if (pattern.test(`${init?.method ?? 'GET'} ${url}`)) return respond();
      }
      // The default create: nothing was there, so it made one.
      return new Response(JSON.stringify({ items: [], item: {} }), { status: 201 });
    }),
  );
  return calls;
}

let handler: ((msg: GatewayMessage) => void) | null = null;

function mount(over: Partial<Parameters<typeof useHitlMirror>[0]> = {}) {
  return renderHook(
    () =>
      useHitlMirror({
        documentId: 'doc-7',
        idToken: 'token',
        people: [{ id: 'dev-alice', name: 'Alice' }],
        onMessage: (h) => {
          handler = h;
          return () => {
            handler = null;
          };
        },
        ...over,
      }),
    {
      // The AUTH SUBJECT, which is where the hook reads it from — never the
      // page's own `userId` prop, which is a per-tab client id.
      wrapper: ({ children }) => (
        <IdentityProvider
          value={{
            userId: 'dev-alice',
            displayName: 'Alice',
            userEmail: null,
            idToken: 'token',
            onSignOut: () => {},
          }}
        >
          {children}
        </IdentityProvider>
      ),
    },
  );
}

function fakeEditor(applied = true): HitlEditorLike & { calls: unknown[] } {
  const calls: unknown[] = [];
  return {
    calls,
    commands: {
      answerHitl: (params) => {
        calls.push(params);
        return applied;
      },
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  handler = null;
});

// ---------------------------------------------------------------------------
// Body -> row
// ---------------------------------------------------------------------------

describe('projecting the ask onto the row', () => {
  it('creates the row under the callout id, in the sentinel section', async () => {
    const calls = stubFetch();
    const { result } = mount();

    act(() => result.current.projectCallout(callout()));

    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]!.method).toBe('POST');
    expect(calls[0]!.url).toContain('/documents/doc-7/sections/_macro/items');
    expect(calls[0]!.body).toEqual({
      itemId: 'hitl-9',
      text: 'Should I drop the legacy columns?',
      // The IDENTITY, never the label — the cross-document query is keyed on it.
      assigneeId: 'dev-alice',
      category: 'hitl',
    });
  });

  it('writes once for an unchanged callout, however many times it is reported', async () => {
    const calls = stubFetch();
    const { result } = mount();

    act(() => result.current.projectCallout(callout()));
    await waitFor(() => expect(calls).toHaveLength(1));
    act(() => result.current.projectCallout(callout()));
    act(() => result.current.projectCallout(callout()));

    expect(calls).toHaveLength(1);
  });

  it('corrects a row that drifted from the body — the body owns the ask', async () => {
    const calls = stubFetch([
      [
        /^POST .*\/items$/,
        () =>
          // 200: the row was already there, addressed to somebody else.
          new Response(
            JSON.stringify({
              item: { itemId: 'hitl-9', text: 'old question', assigneeId: 'dev-bob', status: 'pending' },
            }),
            { status: 200 },
          ),
      ],
    ]);
    const { result } = mount();

    act(() => result.current.projectCallout(callout()));

    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1]!.method).toBe('PATCH');
    expect(calls[1]!.url).toContain('/items/hitl-9');
    expect(calls[1]!.body).toEqual({
      text: 'Should I drop the legacy columns?',
      assigneeId: 'dev-alice',
    });
  });

  it('never corrects a row that is already finished', async () => {
    const calls = stubFetch([
      [
        /^POST .*\/items$/,
        () =>
          new Response(
            JSON.stringify({
              item: { itemId: 'hitl-9', text: 'old question', assigneeId: 'dev-bob', status: 'done' },
            }),
            { status: 200 },
          ),
      ],
    ]);
    const { result } = mount();

    act(() => result.current.projectCallout(callout()));
    await waitFor(() => expect(calls).toHaveLength(1));
    // Its text and addressee are the record of what was actually answered.
    expect(calls.some((c) => c.method === 'PATCH')).toBe(false);
  });

  it('writes nothing at all for a callout no row can be keyed on or addressed to', async () => {
    const calls = stubFetch();
    const { result } = mount();

    act(() => result.current.projectCallout(callout({ id: '' })));
    act(() => result.current.projectCallout(callout({ assignee: '' })));

    await new Promise((r) => setTimeout(r, 10));
    expect(calls).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// The page's answer, and whether it stuck
// ---------------------------------------------------------------------------

describe('mirroring an answer given in the page', () => {
  it('posts it to the answer endpoint and reports ok', async () => {
    const calls = stubFetch([[/^POST .*\/answer$/, () => new Response('{}', { status: 200 })]]);
    const { result } = mount();

    const outcome = await result.current.mirrorAnswer({
      id: 'hitl-9',
      answer: 'yes, drop them',
      answeredAt: '2026-09-08T00:00:00.000Z',
      answeredBy: 'dev-alice',
      callout: callout(),
    });

    expect(outcome).toEqual({ ok: true });
    const post = calls.find((c) => c.url.endsWith('/answer'))!;
    expect(post.url).toContain('/sections/_macro/items/hitl-9/answer');
    expect(post.body).toEqual({ answer: 'yes, drop them' });
  });

  it('carries the refusal back verbatim, which is what RETRACTS the document edit', async () => {
    stubFetch([
      [
        /^POST .*\/answer$/,
        () =>
          new Response(
            JSON.stringify({ error: 'Only the person this callout is addressed to may answer it' }),
            { status: 403 },
          ),
      ],
    ]);
    const { result } = mount();

    const outcome = await result.current.mirrorAnswer({
      id: 'hitl-9',
      answer: 'yes',
      answeredAt: '',
      answeredBy: '',
      callout: callout(),
    });

    expect(outcome.ok).toBe(false);
    expect(outcome.message).toContain('addressed to');
  });

  it('is ok when no row was ever expected — the document is the only reader', async () => {
    const calls = stubFetch();
    const { result } = mount();

    const outcome = await result.current.mirrorAnswer({
      id: '',
      answer: 'yes',
      answeredAt: '',
      answeredBy: '',
      callout: callout({ id: '', assignee: '' }),
    });

    // Exactly what a host that passes no `onAnswered` at all gets, and the
    // honest result: nothing outside the page is polling this callout.
    expect(outcome).toEqual({ ok: true });
    expect(calls).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Row -> body
// ---------------------------------------------------------------------------

describe('catching the body up', () => {
  it('writes an answered row into an unanswered body when the editor attaches', async () => {
    stubFetch([
      [
        /^GET .*\/items$/,
        () =>
          new Response(
            JSON.stringify({
              items: [
                {
                  itemId: 'hitl-9',
                  category: 'hitl',
                  status: 'done',
                  notes: 'yes, drop them',
                  ackedBy: 'dev-alice',
                  ackedAt: '2026-09-08T00:00:00.000Z',
                },
              ],
            }),
            { status: 200 },
          ),
      ],
    ]);
    const { result } = mount();
    const editor = fakeEditor();

    act(() => result.current.attachEditor(editor));

    await waitFor(() => expect(editor.calls).toHaveLength(1));
    expect(editor.calls[0]).toEqual({
      id: 'hitl-9',
      answer: 'yes, drop them',
      answeredBy: 'dev-alice',
      answeredAt: '2026-09-08T00:00:00.000Z',
    });
  });

  it('applies a live answer from the document channel', async () => {
    stubFetch([[/^GET .*\/items$/, () => new Response(JSON.stringify({ items: [] }), { status: 200 })]]);
    const { result } = mount();
    const editor = fakeEditor();
    act(() => result.current.attachEditor(editor));

    act(() => {
      handler?.({
        type: 'social:post',
        payload: {
          type: 'section:item:answered',
          documentId: 'doc-7',
          itemId: 'hitl-9',
          answer: 'hold',
          answeredBy: 'dev-alice',
        },
      } as unknown as GatewayMessage);
    });

    expect(editor.calls).toEqual([
      { id: 'hitl-9', answer: 'hold', answeredBy: 'dev-alice' },
    ]);
  });

  it('ignores an answer for another document', async () => {
    stubFetch([[/^GET .*\/items$/, () => new Response(JSON.stringify({ items: [] }), { status: 200 })]]);
    const { result } = mount();
    const editor = fakeEditor();
    act(() => result.current.attachEditor(editor));

    act(() => {
      handler?.({
        type: 'social:post',
        payload: {
          type: 'section:item:answered',
          documentId: 'doc-OTHER',
          itemId: 'hitl-9',
          answer: 'hold',
        },
      } as unknown as GatewayMessage);
    });

    expect(editor.calls).toHaveLength(0);
  });

  it('repairs a body answer whose mirror write never landed', async () => {
    const calls = stubFetch([
      [
        /^GET .*\/items$/,
        () =>
          new Response(
            JSON.stringify({
              items: [{ itemId: 'hitl-9', category: 'hitl', status: 'pending' }],
            }),
            { status: 200 },
          ),
      ],
      [/^POST .*\/answer$/, () => new Response('{}', { status: 200 })],
    ]);
    const { result } = mount();

    // The page knows this callout and it carries an answer; the row does not.
    act(() => result.current.projectCallout(callout({ answer: 'yes, drop them' })));
    act(() => result.current.attachEditor(fakeEditor()));

    await waitFor(() => {
      const repair = calls.find((c) => c.url.endsWith('/answer'));
      expect(repair?.body).toEqual({ answer: 'yes, drop them' });
    });
  });
});
