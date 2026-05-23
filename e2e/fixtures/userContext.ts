import type { Browser, BrowserContext, Page } from '@playwright/test';
import { installFakeCamera, type FakeCameraOptions } from './fakeCamera';

/**
 * Canonical pre-seeded dev users. Each name corresponds to a `?as=<first>`
 * value in frontend/src/hooks/useAuth.ts (DEV_NAMES) — verified against the
 * Alice/Bob/Carol/Hank entries.
 *
 * Tests should reference these by name (e.g. 'hank') rather than hard-coding
 * userId strings so that any rename in the frontend cascades here cleanly.
 */
export const KNOWN_USERS = [
  'alice',
  'bob',
  'carol',
  'dave',
  'eve',
  'frank',
  'grace',
  'hank',
] as const;

export type KnownUserName = (typeof KNOWN_USERS)[number];

export interface CreateUserOptions {
  /** Dev identity to assume (drives `?as=<as>` and the fake-camera overlay). */
  as: KnownUserName | string;
  /**
   * Optional extra path to land on (e.g. '/hangout-demo'). Defaults to '/'.
   * Will be combined with the ?as= query param.
   */
  path?: string;
  /** Override the base URL (defaults to PLAYWRIGHT_BASE_URL or localhost:15174). */
  baseUrl?: string;
  /** Fake-camera overlay tuning. Label defaults to `as`.toUpperCase(). */
  camera?: FakeCameraOptions;
  /** Skip waiting for the app shell to render (default false). */
  skipReadyWait?: boolean;
}

export interface UserHandle {
  /** Friendly name (matches the ?as= param). */
  as: string;
  /** The isolated browser context — destroy via dispose(). */
  context: BrowserContext;
  /** The single page open in this context. Tests should drive UI through here. */
  page: Page;
  /** Tears down the context. Safe to call multiple times. */
  dispose: () => Promise<void>;
}

const DEFAULT_BASE_URL =
  process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:15174';

/**
 * Builds an isolated browser context for one dev user, grants media
 * permissions, injects the fake camera, and navigates to the app with
 * `?as=<user>` so the SKIP_AUTH dev identity wires up before first render.
 */
export async function createUser(
  browser: Browser,
  opts: CreateUserOptions
): Promise<UserHandle> {
  const baseUrl = opts.baseUrl ?? DEFAULT_BASE_URL;
  const path = opts.path ?? '/';
  const label = opts.camera?.label ?? opts.as.toUpperCase();

  const context = await browser.newContext({
    // Each user gets isolated cookies + localStorage so they don't trample
    // each other's dev_identity sessionStorage / auth_id_token.
    storageState: undefined,
    permissions: ['microphone', 'camera'],
    // Grant the app origin for getUserMedia — chromium enforces this
    // per-origin even with --use-fake-ui-for-media-stream.
    bypassCSP: false,
  });

  // Patch getUserMedia BEFORE any page loads. addInitScript on the context
  // applies the script to every page (current + future) in this context.
  await installFakeCamera(context, { ...opts.camera, label });

  const page = await context.newPage();

  const url = buildUrl(baseUrl, path, opts.as);
  await page.goto(url);

  if (!opts.skipReadyWait) {
    await waitForAppReady(page);
  }

  const handle: UserHandle = {
    as: opts.as,
    context,
    page,
    dispose: async () => {
      if (!context.pages().length) return;
      try {
        await context.close();
      } catch {
        // Already closed — fine.
      }
    },
  };
  return handle;
}

/**
 * Two-user convenience: most call/hangout tests need exactly a caller +
 * a callee. Defaults to hank + carol.
 */
export async function createUserPair(
  browser: Browser,
  opts: { a?: CreateUserOptions; b?: CreateUserOptions } = {}
): Promise<{ a: UserHandle; b: UserHandle; disposeAll: () => Promise<void> }> {
  const a = await createUser(browser, opts.a ?? { as: 'hank' });
  const b = await createUser(browser, opts.b ?? { as: 'carol' });
  return {
    a,
    b,
    disposeAll: async () => {
      await Promise.allSettled([a.dispose(), b.dispose()]);
    },
  };
}

/**
 * Three-user convenience for group-hangout tests. Defaults to
 * hank + carol + bob.
 */
export async function createUserTrio(
  browser: Browser,
  opts: {
    a?: CreateUserOptions;
    b?: CreateUserOptions;
    c?: CreateUserOptions;
  } = {}
): Promise<{
  a: UserHandle;
  b: UserHandle;
  c: UserHandle;
  disposeAll: () => Promise<void>;
}> {
  const a = await createUser(browser, opts.a ?? { as: 'hank' });
  const b = await createUser(browser, opts.b ?? { as: 'carol' });
  const c = await createUser(browser, opts.c ?? { as: 'bob' });
  return {
    a,
    b,
    c,
    disposeAll: async () => {
      await Promise.allSettled([a.dispose(), b.dispose(), c.dispose()]);
    },
  };
}

function buildUrl(baseUrl: string, path: string, as: string): string {
  const base = baseUrl.replace(/\/+$/, '');
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const sep = normalizedPath.includes('?') ? '&' : '?';
  return `${base}${normalizedPath}${sep}as=${encodeURIComponent(as)}`;
}

/**
 * Waits until the React app has mounted past the auth gate. The app's
 * top-level layout renders a chrome with role="navigation" once
 * authenticated; in dev-bypass mode the gate resolves synchronously, so
 * this typically returns in <500ms. A nav region check is more robust
 * than waiting on a specific data-testid that might be removed by a UI
 * refactor.
 */
export async function waitForAppReady(page: Page): Promise<void> {
  await page.waitForLoadState('domcontentloaded');
  // The app shell mounts a <nav> (sidebar/topbar). Wait up to 15s for it
  // to render — covers cold-Vite slow first-load on a fresh dev server.
  await page
    .waitForSelector('nav, [role="navigation"], #root *', {
      state: 'visible',
      timeout: 15_000,
    })
    .catch(() => {
      // Some pages (login-only routes) won't render a <nav>. Don't hard-
      // fail readiness — individual tests assert their own selectors.
    });
}
