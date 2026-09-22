import { test, expect, type Page } from '@playwright/test';

// ----------------------------------------------------------------------------
// E2E: DocumentEditorPage sidebar panel mutual-exclusion
//
// Verifies the contract enforced by `useSidebarPanels.ts`:
//   at most one of { History, My Items, Past Calls } is open at a time.
//   Opening a new panel automatically closes any sibling.
//
// NOTE: The "Workflows" panel was removed in Phase 0 of the doc-types refactor.
// Tests that exercised Workflows toggling have been removed; the remaining
// tests cover the same mutex contract via the surviving panels.
//
// Environment assumptions:
//   - Vite dev server running on http://localhost:5174 (or PLAYWRIGHT_BASE_URL)
//   - VITE_DEV_BYPASS_AUTH=true in frontend/.env (skips Cognito)
//   - NO backend — ws://localhost:8080 + http://localhost:3001 WILL fail.
//     Those failures are tolerated; we only exercise local React/Y.js state.
// ----------------------------------------------------------------------------

const DOC_ROUTE = '/documents/e2e-test-doc';

// Panel-specific titles rendered by the panel's header.
// Sourced from the panel components' <Drawer title=... /> props.
const PANEL_TITLES = {
  history: 'Version History',
  myItems: 'My Mentions & Tasks',
  videoHistory: 'Past Conversations',
} as const;

// Header trigger buttons live in DocumentHeader.tsx, all identified by their
// visible label text. Using a stable role+name locator guards against layout
// drift as long as the label stays the same.
function headerButton(page: Page, name: string | RegExp) {
  return page.getByRole('button', { name, exact: false });
}

function panelHeading(page: Page, title: string) {
  // Every one of these panels is a library `Drawer` now (the local Panel.tsx
  // is gone), and Drawer renders its title as the <h2> that names the panel
  // via aria-labelledby. Targeting the heading ROLE rather than a bare <span>
  // keeps this scoped to the panel's own title and off any header <button>
  // that happens to share the text — the same thing the old `span` selector
  // was buying, expressed as the semantics instead of the tag.
  return page.getByRole('heading', { name: new RegExp(`^${escapeRe(title)}$`) });
}

// The panels do not agree on one close label and should not have to: the
// floating side panels ask for "Close panel" (what this spec has always keyed
// on), while Version History takes Drawer's default "Close".
const CLOSE_BUTTON = /^Close( panel)?$/;

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// A locator rooted to the slide-out panel (fixed, right-anchored). Used when
// we need to target something "inside the panel" unambiguously — e.g. the
// close button, which also exists on other fixed overlays.
function panelRoot(page: Page) {
  // Drawer portals a fixed wrapper whose panel carries the close button. We
  // scope via that button's ancestor, exactly as before.
  return page.locator('div').filter({ has: page.getByRole('button', { name: CLOSE_BUTTON }) }).first();
}

async function gotoEditor(page: Page) {
  // Swallow noisy unhandled promise rejections from the missing backend —
  // they're expected and would otherwise fail the test via page error events.
  page.on('pageerror', (err) => {
    // Only surface true React render errors; drop network/WS-related ones.
    if (/WebSocket|fetch|NetworkError|Failed to fetch/i.test(err.message)) return;
    // Non-network pageerrors still propagate: re-throw via console for triage.
    // eslint-disable-next-line no-console
    console.warn('[e2e] pageerror:', err.message);
  });

  await page.goto(DOC_ROUTE);

  // The "Editor" mode tab is the most reliable page-ready signal: it only
  // renders once DocumentEditorPage (and therefore DocumentHeader) has mounted.
  await expect(headerButton(page, /^Editor$/)).toBeVisible();
  await expect(headerButton(page, /^Review$/)).toBeVisible();
  await expect(headerButton(page, /^Read$/)).toBeVisible();

  // If the editor is empty it shows a "Load Demo Document" CTA — clicking it
  // populates Y.js *locally*, so no backend is needed. This also ensures the
  // section list / TOC render paths are exercised, though the sidebar panel
  // state we care about is independent of document content.
  const loadDemo = page.getByRole('button', { name: /Load Demo Document/i });
  if (await loadDemo.isVisible().catch(() => false)) {
    await loadDemo.click();
  }
}

// NOTE on direct-dispatch clicks: the slide-out panel is a portalled
// `Drawer`, `position: fixed; right: 0`. It visually covers the rightmost
// header buttons (Past Calls, Export, Finalize). It no longer loses its own
// top strip to the AppLayout top bar — Drawer sits at z-9000 against that
// bar's z-50, where the local Panel sat below it at z-60 — but it still
// covers what is underneath it on the right edge. This means
// Playwright's real mouse clicks — even `{ force: true }` — will hit whatever
// sits on top (the panel body, or the Sign Out button). Since we're testing
// the React state machine, not hit-testing, we dispatch the click directly
// on the target DOM element via `.evaluate()`. This still runs the React
// onClick handler and avoids coupling the test to z-index layering bugs.
async function clickDirect(locator: ReturnType<Page['locator']>) {
  await locator.evaluate((el) => (el as HTMLButtonElement).click());
}

// History and Past Calls were moved behind the "⋯ More actions" overflow
// dropdown in DocumentHeader.tsx:283 (commit e2b8dda — toolbar tightening).
// Tests must open the dropdown before clicking those entries.
async function openMoreActions(page: Page) {
  await clickDirect(page.locator('button[title="More actions"]'));
}

test.describe('Sidebar panel mutual exclusion', () => {
  test('My Items and Past Calls participate in the same mutex', async ({ page }) => {
    await gotoEditor(page);

    // My Items button label is "My Items" (may have a "(n)" count suffix).
    await clickDirect(headerButton(page, /^My Items(\s*\(\d+\))?$/));
    await expect(panelHeading(page, PANEL_TITLES.myItems)).toBeVisible();

    // Past Calls now lives in the "⋯ More actions" overflow dropdown — and
    // is only rendered when pastCallsCount > 0 (DocumentHeader.tsx:301). When
    // the dev environment has no past calls, this part of the mutex contract
    // can't be exercised; annotate and bail rather than skipping silently.
    await openMoreActions(page);
    const pastCallsBtn = page.getByRole('button', { name: /^Past Calls(\s*\(\d+\))?$/ });
    if ((await pastCallsBtn.count()) > 0) {
      await clickDirect(pastCallsBtn);
      await expect(panelHeading(page, PANEL_TITLES.videoHistory)).toBeVisible();
      await expect(panelHeading(page, PANEL_TITLES.myItems)).toHaveCount(0);
    } else {
      test.info().annotations.push({
        type: 'skip-reason',
        description:
          'Past Calls entry only renders when pastCallsCount > 0; no calls in this dev environment.',
      });
    }
  });

  // Regression: the panel's z-index must sit above AppLayout's header so the
  // top-right "Close panel" button isn't occluded. If this test fails, someone
  // lowered the Panel's z-index and real users can't close panels by clicking.
  test('close button is reachable by a real mouse click (z-index regression)', async ({ page }) => {
    await gotoEditor(page);
    await openMoreActions(page);
    await clickDirect(page.getByRole('button', { name: /^History$/ }));
    await expect(panelHeading(page, PANEL_TITLES.history)).toBeVisible();

    // Real mouse click (no evaluate fallback). If the header overlays the
    // panel's top strip, Playwright will hit something else and this fails.
    await panelRoot(page).getByRole('button', { name: CLOSE_BUTTON }).click();
    await expect(panelHeading(page, PANEL_TITLES.history)).toHaveCount(0);
  });

  test('closePanel via panel close button allows re-opening a sibling', async ({ page }) => {
    await gotoEditor(page);

    // Open History (now nested in the ⋯ More actions dropdown).
    await openMoreActions(page);
    await clickDirect(page.getByRole('button', { name: /^History$/ }));
    await expect(panelHeading(page, PANEL_TITLES.history)).toBeVisible();

    // Close via the panel's close button. `clickDirect` bypasses hit-testing
    // and still exercises the React onClose handler — which is all this test
    // is about. (The test above it is the one that asserts a REAL mouse click
    // reaches the button; that used to be the documented bug, and Drawer's
    // z-9000 is what fixed it.)
    await clickDirect(panelRoot(page).getByRole('button', { name: CLOSE_BUTTON }));
    await expect(panelHeading(page, PANEL_TITLES.history)).toHaveCount(0);

    // Now open My Items — closePanel() path did not wedge state.
    await clickDirect(headerButton(page, /^My Items(\s*\(\d+\))?$/));
    await expect(panelHeading(page, PANEL_TITLES.myItems)).toBeVisible();
  });
});
