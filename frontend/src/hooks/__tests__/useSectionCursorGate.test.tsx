// frontend/src/hooks/__tests__/useSectionCursorGate.test.tsx
//
// The bug: a document renders one Tiptap editor per section and every one of
// them writes the caret to the SAME awareness key, including once on mount.
// Whichever editor mounted last therefore owns the published caret, so peers
// are told the author is in section N when they are typing in section 1.
//
// These tests drive the gate the way the real adapter drives it — a plain
// `setLocalStateField('cursor', {anchor, head, sectionId})` per editor — and
// assert the published caret follows focus rather than mount order.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { renderHook, act, render } from '@testing-library/react';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import type { GatewayProvider } from '@connorhoehn/realtime-modules/client';
import { TiptapEditor } from '@connorhoehn/realtime-modules/adapters/tiptap';
import { useSectionCursorGate } from '../useSectionCursorGate';

/** Minimal stand-in for GatewayProvider — the gate only touches `awareness`. */
function makeProvider(ydoc: Y.Doc) {
  const awareness = new Awareness(ydoc);
  return { provider: { awareness } as unknown as GatewayProvider, awareness };
}

/**
 * What the Tiptap adapter does on mount and on every selection change.
 * Positions are opaque to the gate, so a marker string is enough.
 */
function publishCaret(
  provider: GatewayProvider | null,
  sectionId: string | undefined,
  marker: string,
) {
  provider?.awareness.setLocalStateField('cursor', {
    anchor: marker, head: marker, ...(sectionId ? { sectionId } : {}),
  });
}

let ydoc: Y.Doc;
let ctx: ReturnType<typeof makeProvider>;

beforeEach(() => {
  ydoc = new Y.Doc();
  ctx = makeProvider(ydoc);
});

afterEach(() => {
  ctx.awareness.destroy();
  ydoc.destroy();
});

describe('useSectionCursorGate', () => {
  it('publishes the caret of the FOCUSED section, not the last one mounted', () => {
    const { result } = renderHook(() => useSectionCursorGate(ctx.provider));
    const gated = result.current.provider;

    // The user is working in section A.
    act(() => result.current.focusSection('sec-a'));
    act(() => publishCaret(gated, 'sec-a', 'A1'));

    expect(ctx.awareness.getLocalState()?.cursor).toMatchObject({
      sectionId: 'sec-a', head: 'A1',
    });

    // Section B's editor mounts (or re-renders) and fires its own initial
    // caret write. Before the gate this overwrote A and won.
    act(() => publishCaret(gated, 'sec-b', 'B1'));

    expect(ctx.awareness.getLocalState()?.cursor).toMatchObject({
      sectionId: 'sec-a', head: 'A1',
    });
  });

  it('follows focus to another section, replaying that editor\'s last caret', () => {
    const { result } = renderHook(() => useSectionCursorGate(ctx.provider));
    const gated = result.current.provider;

    act(() => result.current.focusSection('sec-a'));
    act(() => publishCaret(gated, 'sec-a', 'A1'));
    // B keeps typing-position state while unfocused; it is buffered, not sent.
    act(() => publishCaret(gated, 'sec-b', 'B7'));

    act(() => result.current.focusSection('sec-b'));

    // No keystroke needed — the caret B last computed is published on focus.
    expect(ctx.awareness.getLocalState()?.cursor).toMatchObject({
      sectionId: 'sec-b', head: 'B7',
    });
  });

  it('clears the caret when a section is focused that never published one', () => {
    const { result } = renderHook(() => useSectionCursorGate(ctx.provider));
    const gated = result.current.provider;

    act(() => result.current.focusSection('sec-a'));
    act(() => publishCaret(gated, 'sec-a', 'A1'));
    act(() => result.current.focusSection('sec-c'));

    // Stale A must not be reported as this user's position in C.
    expect(ctx.awareness.getLocalState()?.cursor ?? null).toBeNull();
  });

  it('clears the local caret on blur', () => {
    const { result } = renderHook(() => useSectionCursorGate(ctx.provider));
    const gated = result.current.provider;

    act(() => result.current.focusSection('sec-a'));
    act(() => publishCaret(gated, 'sec-a', 'A1'));
    expect(ctx.awareness.getLocalState()?.cursor).toBeTruthy();

    act(() => result.current.blurSection());
    expect(ctx.awareness.getLocalState()?.cursor ?? null).toBeNull();
  });

  it('drops caret writes from editors with no sectionId (reader views)', () => {
    const { result } = renderHook(() => useSectionCursorGate(ctx.provider));
    const gated = result.current.provider;

    act(() => result.current.focusSection('sec-a'));
    act(() => publishCaret(gated, 'sec-a', 'A1'));
    // ReaderSummary / ReaderSectionCard mount read-only editors with no
    // sectionId. Their mount-time write used to clobber the real caret.
    act(() => publishCaret(gated, undefined, 'READER'));

    expect(ctx.awareness.getLocalState()?.cursor).toMatchObject({
      sectionId: 'sec-a', head: 'A1',
    });
  });

  it('restores the focused caret when another editor clears on unmount', () => {
    const { result } = renderHook(() => useSectionCursorGate(ctx.provider));
    const gated = result.current.provider;

    act(() => result.current.focusSection('sec-a'));
    act(() => publishCaret(gated, 'sec-a', 'A1'));
    // Newer adapter builds clear `cursor` in their unmount cleanup. Section
    // B unmounting must not wipe the caret section A is publishing.
    act(() => gated?.awareness.setLocalStateField('cursor', null));

    expect(ctx.awareness.getLocalState()?.cursor).toMatchObject({
      sectionId: 'sec-a', head: 'A1',
    });
  });

  it('passes every non-cursor awareness field straight through', () => {
    const { result } = renderHook(() => useSectionCursorGate(ctx.provider));
    const gated = result.current.provider;

    act(() => {
      gated?.awareness.setLocalStateField('user', { userId: 'u1', name: 'Ada' });
      gated?.awareness.setLocalStateField('call', { participantId: 'p-1', sessionId: 's-1' });
    });

    expect(ctx.awareness.getLocalState()?.user).toMatchObject({ userId: 'u1' });
    expect(ctx.awareness.getLocalState()?.call).toMatchObject({ participantId: 'p-1' });
    // Reads are untouched too — the proxy must not break `this` binding.
    expect(gated?.awareness.clientID).toBe(ctx.awareness.clientID);
    expect(gated?.awareness.getStates().size).toBe(ctx.awareness.getStates().size);
  });

  it('clears the caret when the gate unmounts', () => {
    const { result, unmount } = renderHook(() => useSectionCursorGate(ctx.provider));
    act(() => result.current.focusSection('sec-a'));
    act(() => publishCaret(result.current.provider, 'sec-a', 'A1'));

    unmount();

    expect(ctx.awareness.getLocalState()?.cursor ?? null).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// The same claim, driven by two REAL Tiptap editors rather than by hand.
// ---------------------------------------------------------------------------

describe('useSectionCursorGate with real TiptapEditor mounts', () => {
  it('publishes only the focused section editor\'s caret', () => {
    const { result } = renderHook(() => useSectionCursorGate(ctx.provider));
    const gated = result.current.provider;

    const fragA = ydoc.getXmlFragment('section:sec-a');
    const fragB = ydoc.getXmlFragment('section:sec-b');

    // sec-a is where the user is; sec-b mounts AFTER it, which under the old
    // behaviour was enough to make sec-b the published caret.
    act(() => result.current.focusSection('sec-a'));

    act(() => {
      render(
        <>
          <TiptapEditor
            ydoc={ydoc}
            fragment={fragA}
            provider={gated}
            sectionId="sec-a"
            user={{ name: 'Ada', color: '#0d9488' }}
            editable
          />
          <TiptapEditor
            ydoc={ydoc}
            fragment={fragB}
            provider={gated}
            sectionId="sec-b"
            user={{ name: 'Ada', color: '#0d9488' }}
            editable
          />
        </>,
      );
    });

    const published = ctx.awareness.getLocalState()?.cursor as
      | { sectionId?: string }
      | undefined;

    // Both editors published a real caret on mount (the adapter's "send
    // initial position"). Only the focused one may reach the wire.
    expect(published?.sectionId).toBe('sec-a');

    // …and focusing the other one hands it over, still with real positions.
    act(() => result.current.focusSection('sec-b'));
    expect(
      (ctx.awareness.getLocalState()?.cursor as { sectionId?: string } | undefined)?.sectionId,
    ).toBe('sec-b');
  });
});
