import { createClient as createRedisClient } from 'redis';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { installFakeCamera, type FakeCameraOptions } from './fakeCamera';
import { isolatedAs } from './runIdentity';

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
  /** Run as the REAL shared dev identity (`dev-<as>`) instead of the
   *  default per-run isolated one (`dev-e2e-<as>-<nonce>`). Only for
   *  specs that genuinely need a shared identity's persistent state. */
  knownIdentity?: boolean;
}

export interface UserHandle {
  /** Friendly base persona (the `as` the spec asked for, e.g. 'hank'). */
  as: string;
  /** The effective `?as=` value in use (e.g. `e2e-hank-x3k9p2`). Use for
   *  mid-spec page.goto() reloads that must keep the same identity. */
  asParam: string;
  /** Canonical subject the app minted (e.g. `dev-e2e-hank-x3k9p2`, or
   *  `dev-hank` with knownIdentity). Use THIS wherever a spec needs a
   *  userId — invite targets, redis keys, recording participants. */
  userId: string;
  /** Friendly display name the persona renders with (e.g. 'Hank Anderson'). */
  displayName: string;
  /** The isolated browser context — destroy via dispose(). */
  context: BrowserContext;
  /** The single page open in this context. Tests should drive UI through here. */
  page: Page;
  /** Tears down the context. Safe to call multiple times. */
  dispose: () => Promise<void>;
}

/** Friendly names the app's dev-auth mints for each base persona —
 *  mirrors DEV_NAMES in frontend/src/hooks/useAuth.ts. */
const DISPLAY_NAMES: Record<string, string> = {
  alice: 'Alice Chen',
  bob: 'Bob Martinez',
  carol: 'Carol Johnson',
  dave: 'Dave Williams',
  eve: 'Eve Thompson',
  frank: 'Frank Davis',
  grace: 'Grace Wilson',
  hank: 'Hank Anderson',
};

// Identity isolation policy — see fixtures/runIdentity.ts (single source
// shared with identity.ts + dataSeeds so browser and WS/REST identities
// resolve to the SAME per-run subject).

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

  // Identity resolution: known base personas default to ISOLATED per-run
  // subjects; a caller-supplied custom string (not in KNOWN_USERS) is
  // passed through untouched.
  const effectiveAs = opts.knownIdentity ? opts.as : isolatedAs(opts.as);
  const userId = `dev-${effectiveAs}`;
  const displayName = DISPLAY_NAMES[opts.as] ?? opts.as;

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

  const url = buildUrl(baseUrl, path, effectiveAs);
  await page.goto(url);

  if (!opts.skipReadyWait) {
    await waitForAppReady(page);
  }

  const handle: UserHandle = {
    as: opts.as,
    asParam: effectiveAs,
    userId,
    displayName,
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
/**
 * Pre-spec lobby hygiene (2026-08-22). Every calls spec shares the
 * `global-hangout` lobby and the same four dev users, and serial specs
 * inherit the previous spec's smoldering call state — live SFU
 * sessions, calls held open by the 30s rejoin grace, ghost invites.
 * Specs that pass solo then flap in-suite. Hard-end any active
 * global-hangout session on the SFU before a multi-user spec starts so
 * each spec opens on a quiet lobby. Best-effort: if the SFU is
 * unreachable the spec proceeds (and will fail on its own merits).
 */
export async function resetSharedLobby(): Promise<void> {
  const sfu = process.env.SFU_BASE_URL ?? 'http://localhost:3901';
  const admin = process.env.SFU_ADMIN_TOKEN ?? 'admin';
  try {
    const res = await fetch(`${sfu}/api/sessions/by-lobby/global-hangout`, {
      headers: { Authorization: `Bearer ${admin}` },
    });
    if (!res.ok) return; // no active session — already quiet
    const body = (await res.json()) as { sessionId?: string };
    if (!body.sessionId) return;
    await fetch(`${sfu}/api/sessions/${encodeURIComponent(body.sessionId)}/end`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${admin}` },
      body: JSON.stringify({ hard: true, reason: 'e2e pre-spec lobby hygiene' }),
    });
  } catch {
    /* SFU unreachable — proceed; the spec will surface it */
  }
  // Gateway-side call state: graced calls (30s rejoin window), invite
  // registries, and lobby indexes survive the SFU session end and pop
  // ResumeCallDialog MODALS over the next spec's pages — the modal
  // backdrop then swallows the Start-hangout click (observed as an 88s
  // click hang). Flush call:* so each spec opens with a quiet gateway.
  try {
    const redis = createRedisClient({
      url: process.env.REDIS_URL ?? 'redis://localhost:16379',
    });
    redis.on('error', () => { /* handled by the catch below */ });
    await redis.connect();
    try {
      let cursor = '0';
      do {
        const res = await redis.scan(cursor, { MATCH: 'call:*', COUNT: 200 });
        cursor = String((res as { cursor: unknown }).cursor);
        const keys = (res as { keys: string[] }).keys;
        if (keys.length > 0) await redis.del(keys);
      } while (cursor !== '0');
    } finally {
      await redis.quit();
    }
  } catch {
    /* Redis unreachable — proceed */
  }
}

export async function createUserPair(
  browser: Browser,
  opts: { a?: CreateUserOptions; b?: CreateUserOptions } = {}
): Promise<{ a: UserHandle; b: UserHandle; disposeAll: () => Promise<void> }> {
  await resetSharedLobby();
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
  await resetSharedLobby();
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
