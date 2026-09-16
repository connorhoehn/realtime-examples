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

  it('hands the shell ONE header height, and the shell pins the row to it', () => {
    // The row's height is a prop of ui-components' AppShell, which draws the
    // row at exactly that height and derives the sidebar's top and the body's
    // minimum height from it (`--app-shell-chrome-h`). The shell used to be
    // hand-rolled here, with the same 53 written into four places by hand.
    expect(appLayout).toContain(`const HEADER_H = ${HEADER_H};`);
    expect(appLayout).toContain('headerHeight={HEADER_H}');
    expect(appLayout).toContain('subheaderHeight={SUBNAV_H}');
  });

  it('leaves no chrome offset written by hand in the shell', () => {
    // No `top: <n>`, no `calc(100vh - …)`, no `position: 'sticky'|'fixed'`:
    // those were the four anchors that drifted apart. Any one of them coming
    // back means the page is positioning chrome the shell already positions.
    expect(appLayout).not.toMatch(/\btop:\s*\d+/);
    expect(appLayout).not.toMatch(/calc\(100vh/);
    expect(appLayout).not.toMatch(/position:\s*'(sticky|fixed)'/);
    expect(appLayout).not.toContain('chromeH');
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

// ---------------------------------------------------------------------------
// The two nav rows share an exact left edge, at every sidebar width
// ---------------------------------------------------------------------------
//
// The comment that used to be here said they could never share one, and it was
// right about the two fixes it considered. Row 1 (Previews / Social /
// Documents / Pipelines) is WINDOW-anchored at x=196, pinned 16px after the
// brand. Row 2 (the section tabs) used to be CONTENT-anchored, living inside
// the column the sidebar offsets — so it sat at sidebarWidth + 32: x=292 open,
// x=88 collapsed. Measured in a browser 2026-09-07: row 1 held at 196 while
// row 2 moved 292 -> 88. Making row 1 follow row 2 would have made the global
// nav jump ~200px on a sidebar toggle, which is worse than the misalignment.
//
// The option it missed was moving row 2 into the window as well. The section
// band is chrome — it names the section, the same thing the global tab above
// it names — so it does not belong in a column that slides. Anchored at
// GLOBAL_NAV_LEFT it shares an exact left edge with row 1 at every sidebar
// width, and neither row moves when the sidebar toggles.
//
// The old floor (`max(32, GLOBAL_NAV_LEFT - SIDEBAR_WIDTH)`) is gone with it.
// It was a real fix for the collapsed case — 56 + 140 = 196, exact — and could
// do nothing for the open one, where the arithmetic goes negative and the 32px
// inset binds instead.

describe('the two nav rows share a left edge', () => {
  const appLayout = read('../AppLayout.tsx');

  it('anchors the section band to the header’s own left edge, unconditionally', () => {
    // The shell's `subheaderInset` is a window-anchored inset, not a function
    // of the sidebar width — collapsing the sidebar must not move the band.
    //
    // The number changed from 196 (under the global nav's first tab) to 24
    // (the header's own padding, where the brand starts). At 196 the band
    // floated in from every edge, aligned with nothing below it and nothing
    // in the rail it sits over; the operator read it as broken padding. What
    // this test protects is that it is a CONSTANT, not that it is 196.
    expect(appLayout).toContain('const SUBNAV_LEFT = 24;');
    expect(appLayout).toContain('subheaderInset={SUBNAV_LEFT}');
    expect(appLayout).not.toContain('SUBNAV_LEFT - SIDEBAR_WIDTH');
  });

  it('measures the band at 36px total, border included', () => {
    // "36px of tabs plus the 1px rule" is the intuitive reading and it is off
    // by one: the tabs are `h-9` and the rule sits INSIDE that box, so the
    // whole band is 36. Measured — band bottom 89, sidebar top 89, seam 0.
    expect(appLayout).toContain('const SUBNAV_H = 36;');
    // The same number the document header's sticky offset reads. If these two
    // drift, the doc header sticks at the wrong place and loses its top row of
    // pixels under the band — the original "nav is not aligned" symptom.
    expect(read('../../index.css')).toContain('--app-subnav-h: 36px;');
  });

  it('gives the band to the shell as its subheader, not to the content column', () => {
    // Inside the content column the band inherited the sidebar's offset and
    // its left edge moved with every toggle. As the shell's subheader it is
    // window-anchored and the sidebar hangs beneath it.
    expect(appLayout).toContain('subheader={sectionNav ? (');
  });
});
