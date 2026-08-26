// Document-level suggestion mode has to reach N INDEPENDENT section
// editors: each has its own ProseMirror state, and the host adapter exposes
// no editor handle, so the extension registers each editor with the
// provider. These tests pin that fan-out — the failure mode it prevents is
// "the toggle looks on but only one section actually tracks changes".

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, act } from '@testing-library/react';
import { useRef } from 'react';
import type { Editor } from '@tiptap/core';
import {
  SuggestionModeProvider,
  useSuggestionModeOptional,
} from '../SuggestionModeContext';

/** Minimal stand-in for a Tiptap editor: records the commands it received. */
function makeEditor(): Editor & { calls: Array<[string, unknown]> } {
  const calls: Array<[string, unknown]> = [];
  return {
    isDestroyed: false,
    calls,
    commands: {
      setSuggestionMode: (v: boolean) => { calls.push(['setSuggestionMode', v]); return true; },
      acceptAllSuggestions: () => { calls.push(['acceptAll', null]); return true; },
      rejectAllSuggestions: () => { calls.push(['rejectAll', null]); return true; },
    },
  } as unknown as Editor & { calls: Array<[string, unknown]> };
}

/** Pulls the context value out for direct driving, and exposes `register`. */
let ctx: ReturnType<typeof useSuggestionModeOptional>;
function Probe() {
  ctx = useSuggestionModeOptional();
  const seen = useRef(false);
  if (!seen.current) seen.current = true;
  return null;
}

/** The `register` callback the extension would call, pulled off the built
 *  extension so the test exercises the REAL wiring, not a parallel copy. */
function registerVia(editor: Editor): () => void {
  const ext = ctx!.extensions[0] as unknown as {
    options: { register: (e: Editor) => (() => void) | void };
  };
  return (ext.options.register(editor) ?? (() => {})) as () => void;
}

beforeEach(() => { ctx = null; });

function setup() {
  render(
    <SuggestionModeProvider user={{ id: 'u1', name: 'Ada' }}>
      <Probe />
    </SuggestionModeProvider>,
  );
}

describe('SuggestionModeProvider', () => {
  it('fans the toggle out to every registered section editor', () => {
    setup();
    const a = makeEditor();
    const b = makeEditor();
    act(() => { registerVia(a); registerVia(b); });

    act(() => ctx!.setEnabled(true));
    expect(a.calls).toContainEqual(['setSuggestionMode', true]);
    expect(b.calls).toContainEqual(['setSuggestionMode', true]);

    act(() => ctx!.setEnabled(false));
    expect(a.calls).toContainEqual(['setSuggestionMode', false]);
    expect(b.calls).toContainEqual(['setSuggestionMode', false]);
  });

  it('brings a LATE-mounting section up in the current mode', () => {
    setup();
    const early = makeEditor();
    act(() => { registerVia(early); });
    act(() => ctx!.setEnabled(true));

    // A section added after the mode was switched on: without this, edits in
    // the new section would land as direct changes while the rest tracked.
    const late = makeEditor();
    act(() => { registerVia(late); });
    expect(late.calls).toEqual([['setSuggestionMode', true]]);
  });

  it('stops driving an editor once it unregisters', () => {
    setup();
    const gone = makeEditor();
    let unregister!: () => void;
    act(() => { unregister = registerVia(gone); });
    act(() => { unregister(); });

    act(() => ctx!.setEnabled(true));
    expect(gone.calls).toEqual([]);
  });

  it('skips a destroyed editor instead of throwing', () => {
    setup();
    const live = makeEditor();
    const dead = makeEditor();
    act(() => { registerVia(live); registerVia(dead); });
    (dead as unknown as { isDestroyed: boolean }).isDestroyed = true;

    expect(() => act(() => ctx!.setEnabled(true))).not.toThrow();
    expect(live.calls).toContainEqual(['setSuggestionMode', true]);
    expect(dead.calls).toEqual([]);
  });

  it('accept/reject all reach every editor', () => {
    setup();
    const a = makeEditor();
    const b = makeEditor();
    act(() => { registerVia(a); registerVia(b); });

    act(() => ctx!.acceptAll());
    act(() => ctx!.rejectAll());
    for (const e of [a, b]) {
      expect(e.calls).toContainEqual(['acceptAll', null]);
      expect(e.calls).toContainEqual(['rejectAll', null]);
    }
  });

  it('keeps the extension array identity stable across a mode flip', () => {
    setup();
    const before = ctx!.extensions;
    act(() => ctx!.setEnabled(true));
    // Schema-affecting extensions are read only at construction; a new array
    // per flip would be silently ignored and invites a rebuild-the-editor fix.
    expect(ctx!.extensions).toBe(before);
  });

  it('is null without a provider — suggestion mode is opt-in', () => {
    let seen: unknown = 'unset';
    function Bare() { seen = useSuggestionModeOptional(); return null; }
    render(<Bare />);
    expect(seen).toBeNull();
  });
});
