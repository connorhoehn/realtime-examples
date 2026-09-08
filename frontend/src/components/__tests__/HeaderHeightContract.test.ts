/**
 * The app header is 53px, and four separate places believe it.
 *
 * Nothing measures the header at runtime. Its height is hard-coded, by hand,
 * into the fixed sidebar's `top`, the body column's `minHeight`, the section
 * sub-nav's sticky `top`, and doc-editor's `sticky top-[53px]`. So the header
 * growing is not a local change — it silently moves four other things.
 *
 * That is exactly what had happened. The bar had no height of its own: it was
 * 12px of padding, whatever the tallest control in the row came to, 12px more,
 * and a 1px rule. A nav item went from 28px to 32px and the bar became 57px
 * while every anchor stayed at 53. The page then carried a permanent 4px
 * scroll, and the moment it scrolled the sub-nav and the document header slid
 * under the bar (z-index 33 and 34, against the header's 50) and lost their
 * top 4px — which is what "the nav is not aligned" looks like on screen.
 *
 * The fix was to pin the header's height rather than its padding, so a taller
 * control can never move the anchors again. These read the source because that
 * is where the coupling lives: jsdom has no layout, so a rendering test cannot
 * see a 4px drift, and the four anchors are in three different files.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

/** The one number. Change it here and every assertion below moves with it. */
const HEADER_H = 53;

describe('the 53px header contract', () => {
  const appLayout = read('../AppLayout.tsx');

  it('pins the header height instead of deriving it from its padding', () => {
    expect(appLayout).toContain(`height: ${HEADER_H},`);
    // Vertical padding would make the height a consequence of the tallest
    // control again, which is the drift this guards.
    expect(appLayout).toContain("padding: '0 1.5rem',");
  });

  it('anchors the fixed sidebar and the body column to that same height', () => {
    expect(appLayout).toContain(`top: ${HEADER_H},`);
    expect(appLayout).toContain(`minHeight: 'calc(100vh - ${HEADER_H}px)'`);
  });

  it('leaves no other header-height literal in the shell to drift away from it', () => {
    // Every two-digit number the shell anchors to the header must be 53. A
    // stale 49 or 57 left behind by a redesign is the failure mode.
    const anchors = [
      ...appLayout.matchAll(/(?:top:\s*|calc\(100vh\s*-\s*)(\d+)/g),
    ].map((m) => Number(m[1]));
    expect(anchors.length).toBeGreaterThan(0);
    for (const value of anchors) {
      // `top: 0` is a legitimate sticky-to-the-window anchor, not a header one.
      if (value === 0) continue;
      expect(value).toBe(HEADER_H);
    }
  });

  it('declares the height as the variable the app stylesheet offsets from', () => {
    // The fourth anchor is no longer a literal in a component: doc-editor's
    // header offsets from `--app-header-h`, so the number lives in exactly one
    // more place and this pins it there.
    expect(read('../../index.css')).toContain(`--app-header-h: ${HEADER_H}px;`);
  });

  it('sticks the document header below BOTH rows, with a class that exists', () => {
    const header = read('../doc-editor/DocumentHeader.tsx');

    // It used to be `sticky top-[53px] z-[34]`. Neither arbitrary value is in
    // ui-components' precompiled sheet, and this app has no Tailwind build --
    // so both emitted nothing and the header was `position: sticky` with
    // `top: auto`. It never stuck. And 53px would have been the wrong number
    // anyway: the section band is itself sticky at 53, so the document header
    // belongs below both rows.
    // Read the class constant itself, not the whole file: the comment above it
    // quotes the old broken value on purpose, and a whole-file regex would
    // fail on the explanation rather than on the code.
    const headerClass = header.match(/const HEADER_CLASS =\s*([\s\S]*?);/)?.[1] ?? '';
    expect(headerClass).toContain('app-sticky-below-subnav');
    expect(headerClass).not.toMatch(/top-\[\d+px\]|z-\[\d+\]/);

    const css = read('../../index.css');
    expect(css).toContain('.app-sticky-below-subnav');
    expect(css).toContain('calc(var(--app-header-h) + var(--app-subnav-h))');
  });
});
