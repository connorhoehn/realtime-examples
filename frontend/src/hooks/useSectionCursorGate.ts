// frontend/src/hooks/useSectionCursorGate.ts
//
// Focus-gates the caret that a document publishes into Y.js awareness.
//
// THE BUG THIS FIXES
// ------------------
// A document renders one Tiptap editor per section, and every one of them
// writes the caret to the SAME awareness key:
//
//     provider.awareness.setLocalStateField('cursor', { anchor, head, sectionId })
//
// The adapter (@connorhoehn/realtime-modules/adapters/tiptap) does that on
// every `selectionUpdate` *and once on mount* ("send initial position"). Since
// awareness has exactly one `cursor` slot per client, the last editor to mount
// overwrites everyone before it. On a ten-section document, peers are told the
// author is at the top of section ten — regardless of where the author is
// actually working. Read-only reader/summary editors mount too and publish a
// caret with no section at all, which is worse: it points nowhere.
//
// THE GATE
// --------
// Rather than patch N call sites (the write lives in a published package, and
// the section renderers are spread across src/renderers/*), this wraps the
// provider once, at the page boundary, in a transparent proxy. Every caret
// write carries its own `sectionId`, so the proxy can attribute each write to
// the editor that made it and let exactly one through: the focused section's.
//
//   - write for the focused section  → published
//   - write for any other section    → buffered, not published
//   - write with no sectionId at all → dropped (read-only reader editors)
//   - focus moves to another section → that section's buffered caret is
//     published immediately, so following focus costs no keystroke
//   - focus leaves the document      → the caret is cleared, not left stale
//
// Everything except the `cursor` field passes straight through, so identity,
// presence and any future awareness field are untouched.
//
// TWO COPIES OF THE EDITOR (verified 2026-08-25)
// ----------------------------------------------
// The same component exists twice, with identical props:
//
//   @connorhoehn/realtime-modules/adapters/tiptap   ← what this app imports
//   @connorhoehn/ui-components/doc-editor           ← the newer fork
//
// The ui-components fork is ahead on three real bugs: it clears `cursor` on
// unmount (the adapter leaves a ghost caret in awareness pointing into an
// unmounted section), it lists `sectionId` in the `updateCursors` dep array
// (the adapter filters peers against a stale id after a section change), and
// it holds the overlay container in state rather than reading a ref during
// render (the adapter mis-positions every caret on first paint). It also
// dropped the import-time `console.warn` monkey-patch the adapter still
// installs on any app that imports it.
//
// It is nevertheless NOT adoptable here yet: the fork was restyled onto
// Tailwind utilities, and this app has no Tailwind build — only
// ui-components' precompiled CSS. Its cursor overlay leans on classes that
// are absent from that stylesheet (opacity-[0.12], opacity-[0.06],
// opacity-[0.55], z-[11], w-0.5, text-[10px], rounded-[4px_4px_4px_0]), so
// remote selections would render at full opacity with the wrong caret width.
// Converging means fixing the fork's shipped CSS first, then a coordinated
// import swap — both outside this change.

import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { GatewayProvider } from '@connorhoehn/realtime-modules/client';

/** The payload the Tiptap adapter writes into `cursor`. */
interface CaretWrite {
  anchor: unknown;
  head: unknown;
  sectionId?: string | null;
}

export interface SectionCursorGate {
  /**
   * Drop-in replacement for the provider, safe to hand to every editor.
   * Identical to the input in every respect except that caret writes are
   * filtered by focus.
   */
  provider: GatewayProvider | null;
  /** The user focused (or clicked into) this section's editor. */
  focusSection: (sectionId: string) => void;
  /** Focus left the document body — clears the published caret. */
  blurSection: () => void;
}

export function useSectionCursorGate(
  provider: GatewayProvider | null,
): SectionCursorGate {
  const focusedRef = useRef<string | null>(null);
  /** Last caret each section's editor tried to publish, focused or not. */
  const bufferRef = useRef<Map<string, CaretWrite>>(new Map());
  /** True once we have written a non-null caret, so cleanup knows to clear. */
  const publishedRef = useRef(false);

  const providerRef = useRef(provider);
  providerRef.current = provider;

  const writeCaret = useCallback((value: CaretWrite | null) => {
    const p = providerRef.current;
    if (!p?.awareness) return;
    p.awareness.setLocalStateField('cursor', value);
    publishedRef.current = value != null;
  }, []);

  const gatedProvider = useMemo(() => {
    if (!provider) return null;

    const realAwareness = provider.awareness;

    const awarenessProxy = new Proxy(realAwareness, {
      get(target, prop) {
        if (prop === 'setLocalStateField') {
          return (field: string, value: unknown) => {
            if (field !== 'cursor') {
              target.setLocalStateField(field, value);
              return;
            }

            if (value == null) {
              // An editor is clearing its caret (the adapter does this on
              // unmount in newer builds). Honour it, then restore the focused
              // section's caret — otherwise unmounting section 3 silently
              // wipes the caret section 1 is legitimately publishing.
              target.setLocalStateField('cursor', null);
              publishedRef.current = false;
              const focused = focusedRef.current;
              const buffered = focused ? bufferRef.current.get(focused) : undefined;
              if (buffered) {
                target.setLocalStateField('cursor', buffered);
                publishedRef.current = true;
              }
              return;
            }

            const caret = value as CaretWrite;
            const sectionId = caret.sectionId ?? null;
            // No section id: a read-only reader/summary editor. It has no
            // caret worth broadcasting and no way to be "focused", so it must
            // never win the single cursor slot.
            if (!sectionId) return;

            bufferRef.current.set(sectionId, caret);
            if (sectionId !== focusedRef.current) return;

            target.setLocalStateField('cursor', caret);
            publishedRef.current = true;
          };
        }
        // Receiver is forced to the real instance: getters and rebound methods
        // must see `this` as the awareness, never as the proxy — y-protocols
        // reads `this.states` / `this.meta` / `this.clientID` internally.
        const value = Reflect.get(target, prop, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });

    return new Proxy(provider, {
      get(target, prop) {
        if (prop === 'awareness') return awarenessProxy;
        const value = Reflect.get(target, prop, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }) as GatewayProvider;
  }, [provider]);

  const focusSection = useCallback((sectionId: string) => {
    if (focusedRef.current === sectionId) return;
    focusedRef.current = sectionId;
    // Publish whatever that editor last computed. If it has never published
    // (freshly mounted, no selection yet) clear instead, so the previous
    // section's caret doesn't linger as this user's reported position.
    writeCaret(bufferRef.current.get(sectionId) ?? null);
  }, [writeCaret]);

  const blurSection = useCallback(() => {
    if (focusedRef.current === null) return;
    focusedRef.current = null;
    writeCaret(null);
  }, [writeCaret]);

  // Provider swap (reconnect) or page unmount: don't leave a caret behind
  // pointing into a document nobody is looking at.
  useEffect(() => {
    const buffered = bufferRef.current;
    return () => {
      focusedRef.current = null;
      buffered.clear();
      if (publishedRef.current) writeCaret(null);
    };
  }, [provider, writeCaret]);

  // Stable identity: callers put this in useCallback dep arrays (the page's
  // handleSectionFocus does), and a fresh object each render would make every
  // one of those callbacks unstable and re-render the whole section list.
  return useMemo(
    () => ({ provider: gatedProvider, focusSection, blurSection }),
    [gatedProvider, focusSection, blurSection],
  );
}
