// App-chrome legibility gate — measured in a real browser, in BOTH themes.
//
// The bug this exists to stop: the hamburger app menu (AppMenu →
// ui-components <DropdownMenu> → <InlinePopover>) painted its panel with a
// hardcoded `bg-white`, while every label inside used `--color-text-primary`
// (which correctly flips to near-white in dark). With `data-theme="dark"`
// the panel stayed WHITE and every label became a near-invisible light grey
// — CONTENT / Document Types / Data Types / AUTOMATION / ANALYTICS /
// DEVELOPER and all their rows. Only the ACTIVE row was readable, because
// it paints its own `bg-[var(--color-surface-hover)]` (dark) underneath.
//
// It is the same defect CLASS that produced the call-chrome white-on-white
// bug (see ui-components tests/e2e/call-chrome-contrast.spec.ts): a colour
// that does NOT follow the theme paired with one that does.
//
// Unit tests cannot see colour, which is exactly how this class of bug keeps
// shipping. So this spec drives the real app, opens the real chrome, reads
// COMPUTED colours out of the browser, composites every translucent layer,
// and asserts WCAG contrast:
//
//   - text            >= 4.5:1  (WCAG 1.4.3, normal-size text)
//   - icons / glyphs  >= 3.0:1  (WCAG 1.4.11, non-text contrast)
//
// It also asserts each surface actually PAINTS an opaque background — a
// transparent panel lets the page show through and makes any contrast
// number meaningless.

import { test, expect, type Page, type Locator } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const SHOTS =
  process.env.APP_CHROME_SHOT_DIR ??
  join(process.cwd(), 'test-results', 'app-chrome-contrast');

const THEMES = ['light', 'dark'] as const;
const FLOOR = { text: 4.5, icon: 3 } as const;

interface Reading {
  ratio: number;
  fg: string;
  bg: string;
  opaque: boolean;
}

/**
 * Reads an element's rendered text colour and the colour actually behind it,
 * then returns the WCAG contrast ratio.
 *
 * Both halves matter. Foregrounds are often translucent (`text-white/60` →
 * an alpha colour) so they must be composited over their backdrop before
 * their luminance means anything; and the backdrop is a STACK — a hover pill
 * over a card over the page — so we walk ancestors until something opaque
 * stops us and composite downwards.
 *
 * Compositing goes through a 1x1 canvas rather than a hand-rolled parser:
 * Tailwind v4 emits `color-mix(in oklab, ...)` for every `/opacity` utility,
 * which Chrome serialises as `oklab(0.99 0 0 / 0.6)`. A regex over `rgba(...)`
 * silently reads that as fully transparent, and every element then "matches"
 * its own background at a perfect 1.00:1 — a vacuous pass. The browser's own
 * paint pipeline is exact for any syntax it can emit.
 */
async function readContrastAt(page: Page, handleSelector: string, nth: number): Promise<Reading> {
  return page.evaluate(
    ({ sel, index }) => {
      const el = document.querySelectorAll(sel)[index] as HTMLElement | undefined;
      if (!el) throw new Error(`no element at index ${index} of ${sel}`);

      const cv = document.createElement('canvas');
      cv.width = cv.height = 1;
      const ctx = cv.getContext('2d', { willReadFrequently: true })!;
      const px = () => {
        const d = ctx.getImageData(0, 0, 1, 1).data;
        return [d[0]!, d[1]!, d[2]!, d[3]! / 255] as [number, number, number, number];
      };
      const alphaOf = (c: string) => {
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillStyle = '#000';
        ctx.fillStyle = c;
        ctx.fillRect(0, 0, 1, 1);
        return px()[3];
      };
      /** Paint `layers` bottom-up over an opaque `base`, return the result. */
      const flatten = (layers: string[], base: [number, number, number]): [number, number, number] => {
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillStyle = `rgb(${base[0]}, ${base[1]}, ${base[2]})`;
        ctx.fillRect(0, 0, 1, 1);
        for (const c of layers) {
          ctx.fillStyle = c;
          ctx.fillRect(0, 0, 1, 1);
        }
        const [r, g, b] = px();
        return [r, g, b];
      };
      const lum = (c: [number, number, number]) => {
        const f = (v: number) => {
          const s = v / 255;
          return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
        };
        return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
      };
      const hex = (c: [number, number, number]) =>
        '#' + c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');

      // Backdrop stack, nearest-first, stopping at the first opaque layer.
      const stack: string[] = [];
      let opaque = false;
      for (let node: HTMLElement | null = el; node; node = node.parentElement) {
        const c = getComputedStyle(node).backgroundColor;
        const a = alphaOf(c);
        if (a > 0) {
          stack.push(c);
          if (a >= 1) {
            opaque = true;
            break;
          }
        }
      }
      stack.reverse();
      const bg = flatten(stack, [255, 255, 255]);
      const fg = flatten([...stack, getComputedStyle(el).color], [255, 255, 255]);
      const [l1, l2] = [lum(fg), lum(bg)];
      const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);

      return { ratio, fg: hex(fg), bg: hex(bg), opaque };
    },
    { sel: handleSelector, index: nth },
  );
}

/**
 * Stamps `data-theme` on <html> BEFORE the app boots.
 *
 * The obvious one-liner does not work: Playwright runs init scripts at
 * document-start, when `document.documentElement` is still null, so
 * `document.documentElement.setAttribute(...)` throws and the script dies with
 * no visible error. The page then renders in the DEFAULT theme and the "dark"
 * half of this suite quietly becomes a duplicate of the light half — a suite
 * that cannot fail. Hence the MutationObserver, plus the hard assertion in
 * `openApp` that the attribute really landed.
 *
 * The app also persists its own choice under `wsg-theme`; we seed that too so
 * the app's ThemeProvider does not overwrite the attribute on mount.
 */
async function applyTheme(page: Page, theme: string) {
  await page.addInitScript((t) => {
    try {
      localStorage.setItem('wsg-theme', t as string);
    } catch {
      /* storage unavailable — the attribute below is what actually matters */
    }
    const apply = () => {
      if (!document.documentElement) return false;
      document.documentElement.setAttribute('data-theme', t as string);
      return true;
    };
    if (!apply()) {
      const obs = new MutationObserver(() => {
        if (apply()) obs.disconnect();
      });
      obs.observe(document, { childList: true, subtree: true });
    }
    // The app may re-stamp on mount; re-assert once the body exists.
    document.addEventListener('DOMContentLoaded', apply);
  }, theme);
}

/**
 * Navigates, then proves the page ACTUALLY RENDERED and the theme ACTUALLY
 * LANDED. Both gates matter: a blank page makes every contrast probe below
 * vacuously pass (nothing matches, nothing is measured), and a theme that
 * silently failed to apply turns the dark run into a second light run.
 */
async function openApp(page: Page, theme: string, path = '/pipelines') {
  page.on('pageerror', (err) => {
    if (/WebSocket|fetch|NetworkError|Failed to fetch|UserPoolId|ClientId/i.test(err.message)) return;
    console.warn('[app-chrome-contrast] pageerror:', err.message);
  });
  await applyTheme(page, theme);
  // The Vite dev server restarts on HMR, so a cold navigation can land on a
  // socket that is mid-restart (ERR_CONNECTION_RESET / _REFUSED). Retry the
  // NAVIGATION only — every assertion below still has to pass on its own.
  let lastErr: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await page.goto(path);
      lastErr = undefined;
      break;
    } catch (err) {
      lastErr = err;
      await page.waitForTimeout(2000);
    }
  }
  if (lastErr) throw lastErr;

  // 1. The theme attribute really is on <html>.
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);

  // 2. The app really rendered: the shell painted, and it painted the
  //    theme's own surface colour rather than the browser's default white.
  await expect(page.locator('#root')).toBeVisible();
  const rendered = await page.evaluate(() => {
    const root = document.getElementById('root');
    return {
      nodes: root ? root.querySelectorAll('*').length : 0,
      bodyBg: getComputedStyle(document.body).backgroundColor,
      surface: getComputedStyle(document.documentElement)
        .getPropertyValue('--color-surface')
        .trim(),
    };
  });
  expect(rendered.nodes, 'app rendered nothing — every probe below would pass vacuously').toBeGreaterThan(50);
  // --color-surface is #ffffff in light and #1e293b in dark. If the dark run
  // reports the light value the theme did not take and this suite is a lie.
  // (Chrome may serialise #ffffff back as the shorthand #fff — expand it.)
  const expand = (h: string) =>
    /^#[0-9a-f]{3}$/.test(h) ? '#' + h.slice(1).split('').map((c) => c + c).join('') : h;
  expect(expand(rendered.surface.toLowerCase()), `--color-surface for ${theme}`).toBe(
    theme === 'dark' ? '#1e293b' : '#ffffff',
  );
}

interface Probe {
  name: string;
  selector: string;
  kind: 'text' | 'icon';
  /** Measure every match, not just the first. */
  all?: boolean;
}

/** Runs `probes`, collecting every failure so one run reports them all. */
async function assertContrast(page: Page, theme: string, label: string, probes: Probe[]) {
  const failures: string[] = [];
  for (const probe of probes) {
    const count = await page.locator(probe.selector).count();
    if (count === 0) {
      failures.push(`${probe.name}: no element matched ${probe.selector}`);
      continue;
    }
    const n = probe.all ? Math.min(count, 12) : 1;
    for (let i = 0; i < n; i++) {
      const r = await readContrastAt(page, probe.selector, i);
      const floor = FLOOR[probe.kind];
      const tag = probe.all ? `${probe.name}[${i}]` : probe.name;
      // eslint-disable-next-line no-console
      console.log(`[${theme}] ${tag.padEnd(34)} ${r.ratio.toFixed(2)}:1  fg=${r.fg} bg=${r.bg}`);
      if (!r.opaque) {
        failures.push(`${tag}: nothing opaque paints behind it — surface missing`);
      }
      if (r.ratio < floor) {
        failures.push(`${tag}: ${r.ratio.toFixed(2)}:1 < ${floor}:1 (fg ${r.fg} on bg ${r.bg})`);
      }
    }
  }
  expect(failures, `${label} contrast failures in ${theme} theme`).toEqual([]);
}

/** Opens the top-right hamburger menu and waits for its portalled panel. */
async function openAppMenu(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'Open app menu' }).click();
  const panel = page.getByTestId('dropdown-menu');
  await expect(panel).toBeVisible();
  // The panel is PORTALLED to document.body, so it escapes any subtree that
  // carries the theme. Assert it really has items before measuring them.
  await expect(panel.getByRole('menuitem').first()).toBeVisible();
  return panel;
}

for (const theme of THEMES) {
  test.describe(`app chrome is legible — ${theme} theme`, () => {
    test('the hamburger app menu clears its WCAG floor', async ({ page }) => {
      await openApp(page, theme);
      const panel = await openAppMenu(page);

      mkdirSync(SHOTS, { recursive: true });
      await panel.screenshot({ path: join(SHOTS, `app-menu-${theme}.png`) });

      // Every row and every section heading, not a sample — the reported bug
      // left exactly one row (the active one) readable, so a first-match-only
      // probe could have passed while the menu was unusable.
      await assertContrast(page, theme, 'app menu', [
        {
          name: 'menu section heading',
          selector: '[data-testid="dropdown-menu"] [role="group"] > div:not([role])',
          kind: 'text',
          all: true,
        },
        {
          name: 'menu item',
          selector: '[data-testid="dropdown-menu"] [role="menuitem"]',
          kind: 'text',
          all: true,
        },
      ]);
    });

    test('the app menu panel paints the themed surface, not a hardcoded white', async ({ page }) => {
      // Belt and braces: the ratio check above would also catch a regression,
      // but this names the cause. The portalled panel must resolve
      // --color-surface, which is #ffffff light / #1e293b dark. A hardcoded
      // `bg-white` reads rgb(255,255,255) in BOTH.
      await openApp(page, theme);
      await openAppMenu(page);
      const bg = await page.evaluate(() => {
        const el = document.querySelector('[data-testid="dropdown-menu"]') as HTMLElement;
        return getComputedStyle(el).backgroundColor;
      });
      expect(bg).toBe(theme === 'dark' ? 'rgb(30, 41, 59)' : 'rgb(255, 255, 255)');
    });

    test('the collapsible sidebar rows clear their WCAG floor', async ({ page }) => {
      await openApp(page, theme, '/documents');
      const sidebar = page.getByTestId('collapsible-sidebar');
      // NOT test.skip: a silent skip here is how a "0 white panels" pass ends
      // up vacuous. If the sidebar stopped mounting on /documents this gate
      // must say so out loud.
      await expect(sidebar, 'collapsible sidebar did not mount on /documents').toBeVisible();

      mkdirSync(SHOTS, { recursive: true });
      await sidebar.screenshot({ path: join(SHOTS, `sidebar-${theme}.png`) });

      await assertContrast(page, theme, 'sidebar', [
        {
          name: 'sidebar section heading',
          selector: '[data-testid="collapsible-sidebar"] [data-testid^="sidebar-section-"]',
          kind: 'text',
          all: true,
        },
      ]);
    });
  });
}

// The strongest statement of the rule, and the one that generalises past the
// two components above: in DARK theme, no visible surface may stay LIGHT. A
// theme-blind literal (`bg-white`, `background: '#fff'`, `'#fafbfc'`) survives
// the flip and strands whatever text lands on it — which is how the app menu,
// the Documents list cards, and before them the call widget all broke.
//
// Deliberately measured by LUMINANCE, not by an exact match on white: the
// first version of this sweep tested `=== 'rgb(255, 255, 255)'` and sailed
// straight past the Data Types panel, which was #fafbfc.
//
// Only the PAINTER is reported. A white card has dozens of light descendants
// that merely inherit it, so any element whose parent is already light is
// skipped — otherwise one bad card buries the real cause in noise.
function lightSurfaceSweep(page: Page) {
  return page.evaluate(() => {
    const parse = (c: string) => {
      const m = /^rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)$/.exec(c);
      if (!m) return null;
      const a = m[4] === undefined ? 1 : parseFloat(m[4]);
      return { r: +m[1], g: +m[2], b: +m[3], a };
    };
    const lum = (r: number, g: number, b: number) => {
      const f = (v: number) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
      };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    // Above this, a surface reads as "paper" rather than as dark chrome.
    // The dark palette's lightest surface (#334155) sits at 0.05.
    const LIGHT = 0.45;
    const isLight = (c: string) => {
      const p = parse(c);
      return !!p && p.a >= 0.9 && lum(p.r, p.g, p.b) >= LIGHT;
    };

    const out: string[] = [];
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('#root *'))) {
      const r = el.getBoundingClientRect();
      // Only surfaces a user can actually see and land text on. Small
      // fixed-light affordances (toggle knobs, QR quiet zones, avatar rings)
      // are deliberate — see the comments at those sites in ui-components.
      if (r.width < 90 || r.height < 26) continue;
      const s = getComputedStyle(el);
      if (s.visibility === 'hidden' || s.display === 'none' || s.opacity === '0') continue;
      if (!isLight(s.backgroundColor)) continue;
      const p = el.parentElement;
      if (p && isLight(getComputedStyle(p).backgroundColor)) continue; // inherited, not painted
      const id = el.getAttribute('data-testid');
      const cls = (el.className || '').toString().split(' ').slice(0, 3).join('.');
      out.push(`${s.backgroundColor} ${el.tagName}${id ? `[${id}]` : ''}${cls ? `.${cls}` : ''}`);
    }
    return out;
  });
}

// Every route a user can reach from the top nav.
//
// KNOWN RED, and deliberately not skipped — /previews still reports one white
// surface. It is the `SharedTextEditor` contenteditable, which lives in
// @connorhoehn/realtime-modules (src/client/SharedTextEditor.tsx:136), an
// off-limits repo for this workstream. The fix there is two lines:
//   background: disabled ? '#f8fafc' : '#ffffff'
//     -> 'var(--color-surface-inset, #f8fafc)' / 'var(--color-surface, #ffffff)'
//   color: '#1e293b' -> 'var(--color-text-primary, #1e293b)'
// Leaving the test red rather than skipped keeps the handoff visible.
const SWEEP_ROUTES = [
  '/previews', '/social', '/documents', '/document-types', '/field-types',
  '/messages', '/recordings', '/pipelines', '/dashboard',
];

for (const route of SWEEP_ROUTES) {
  test(`no dark-theme surface on ${route} stays light`, async ({ page }) => {
    await openApp(page, 'dark', route);
    // The route's OWN content must have painted. openApp only proves the
    // shell rendered, and the shell alone would make this sweep trivially
    // clean — the shell is already dark.
    await expect
      .poll(async () => page.locator('#root *').count(), { timeout: 15_000 })
      .toBeGreaterThan(150);

    const offenders = await lightSurfaceSweep(page);
    expect(offenders, `light surfaces surviving into dark theme on ${route}`).toEqual([]);
  });
}

test('the Documents list cards are dark, and their text clears its floor', async ({ page }) => {
  // The operator's second report: every document row rendered as a bright
  // white card stacked down a dark page. The sweep above would catch the
  // card, but this names it and also checks the text ON the card, which is
  // the half that goes wrong when only the surface is fixed.
  await openApp(page, 'dark', '/documents');
  const card = page.locator('[data-testid^="document-card-"]').first();
  await expect(card, 'no document cards rendered — the probes below would be vacuous').toBeVisible();

  mkdirSync(SHOTS, { recursive: true });
  await page.locator('[data-testid^="document-card-"]').first().screenshot({
    path: join(SHOTS, 'document-card-dark.png'),
  });

  const bg = await page.evaluate(() => {
    const el = document.querySelector('[data-testid^="document-card-"]') as HTMLElement;
    return getComputedStyle(el).backgroundColor;
  });
  expect(bg, 'document card must paint --color-surface, not a literal white').toBe('rgb(30, 41, 59)');

  await assertContrast(page, 'dark', 'document card', [
    { name: 'card title', selector: '[data-testid="document-card-title"]', kind: 'text', all: true },
    { name: 'card status badge', selector: '[data-testid^="document-card-"] span[style*="border-radius: 9999px"]', kind: 'text', all: true },
  ]);
});

test('the document EDITOR is dark, and it actually rendered', async ({ page }) => {
  // The operator's third report: the whole document interior (header strip,
  // section cards, toolbar, action rows, contents panel) rendered light.
  //
  // The render assertion is the point of this test, not boilerplate. While
  // the editor was crashing on an unrelated ProseMirror fault the sweep
  // below returned CLEAN — because an error boundary had replaced the entire
  // document with a red panel, so there were no light surfaces left to find.
  // That is a vacuous pass of exactly the kind this suite exists to refuse,
  // so a crashed editor must fail here LOUDLY and say which failure it is.
  await openApp(page, 'dark', '/documents');
  const card = page.locator('[data-testid^="document-card-"]').first();
  await expect(card, 'no documents to open — cannot reach the editor').toBeVisible();
  await card.click();
  await expect(page).toHaveURL(/\/documents\/[^/]+/);

  const crash = page.getByText(/Something went wrong/i);
  const rendered = page.locator('[data-testid="document-header"], [data-testid^="section-block"]').first();
  await expect
    .poll(async () => (await crash.count()) > 0 || (await rendered.count()) > 0, { timeout: 20_000 })
    .toBe(true);
  expect(
    await crash.count(),
    'the editor crashed, so no theming claim can be made about it — fix the crash, then re-read this test',
  ).toBe(0);

  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: join(SHOTS, 'document-editor-dark.png') });

  const offenders = await lightSurfaceSweep(page);
  expect(offenders, 'light surfaces surviving into dark theme in the document editor').toEqual([]);
});

test('no dark-theme chrome in the open app menu is painted a hardcoded white', async ({ page }) => {
  // Same sweep with the portalled menu OPEN — the original defect lived in a
  // surface that only exists while the menu is open, so a closed-menu sweep
  // would have missed it entirely.
  await openApp(page, 'dark');
  await openAppMenu(page);

  const offenders = await page.evaluate(() => {
    const out: string[] = [];
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('body *'))) {
      const r = el.getBoundingClientRect();
      if (r.width < 80 || r.height < 24) continue;
      const s = getComputedStyle(el);
      if (s.visibility === 'hidden' || s.display === 'none' || s.opacity === '0') continue;
      if (s.backgroundColor !== 'rgb(255, 255, 255)') continue;
      const id = el.getAttribute('data-testid') ?? el.tagName.toLowerCase();
      out.push(`${id}.${(el.className || '').toString().split(' ').slice(0, 3).join('.')}`);
    }
    return out;
  });
  expect(offenders, 'opaque-white chrome surviving into dark theme').toEqual([]);
});
