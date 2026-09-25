// frontend/e2e/helpers/twoPeople.ts
//
// ⚠️ NEW SHARED HELPER — read this before adding to it.
//
// The five specs added alongside this file all codify recipes that were only
// ever performed by a human driving two browser tabs. They all need the same
// three things, so those three things live here rather than being copied five
// times:
//
//   1. Two (or three) browser contexts that are DIFFERENT PEOPLE.
//   2. The dev subject id each of those people will have, known to the test
//      BEFORE the browser is opened — which is what lets a spec compose a DM
//      channel, or a share, without scraping it off the page.
//   3. A dev bearer token for the same subject, so a spec can set up state
//      (create a room, ask platform-api what is live) over HTTP instead of
//      clicking its way there.
//
// ## Why two contexts is the whole ballgame
//
// `useAuth.ts` mints a dev identity PER TAB and stores it in sessionStorage —
// deliberately not localStorage, which would share one identity across every
// tab in a profile. Two Playwright contexts therefore come up as two different
// people with no work at all, and that is the only reason any of these
// features can be tested. A single context cannot exercise ANY of them:
//
//   • a document card that credits its author only differs from one that
//     credits its sharer when those are two people;
//   • a tracked insertion attributed by name is attributed to whoever typed
//     it, and one typist proves nothing about the attribution;
//   • the audience is BY DEFINITION not the broadcaster — the Watch button is
//     offered to one and withheld from the other, off the same state;
//   • an attachment rendering "from their own credentials" is a claim about a
//     bearer that is not the uploader's.
//
// ## `?as=e2e-<persona>-<nonce>`
//
// useAuth has a second dev-identity path just for this: `?as=e2e-hank-ab12cd`
// mints the subject `dev-e2e-hank-ab12cd` while keeping Hank Anderson's
// display NAME. Two consequences the specs depend on:
//
//   • the subject is fresh per run, so nothing collides with a human's open
//     browser session, with another spec, or with a per-user rate limit
//     (platform-api allows 5 room creates per hour per user);
//   • the subject is DERIVABLE — `subjectFor('hank', nonce)` — so a spec knows
//     its peer's userId before that peer's tab exists.
//
// The display name is NOT unique, and specs must not assume it is. The real
// `dev-hank` is in the static directory too, so `usePeopleDirectory` sees two
// people called "Hank Anderson" and `disambiguateDisplayNames` suffixes BOTH:
// the label becomes `Hank Anderson (@e2e-hank-ab12cd)`. Every name assertion
// in these specs is therefore a `startsWith`-shaped regex, never an equality.
//
// ## Environment
//
//   frontend      http://localhost:15174   (PLAYWRIGHT_BASE_URL)
//   gateway       ws://localhost:18080
//   platform-api  http://localhost:13001   (PLATFORM_API_URL)
//   LVS SFU       http://localhost:3901    (VIDEO_ENDPOINT)
//
// and `VITE_DEV_BYPASS_AUTH=true` in frontend/.env.local, without which `?as=`
// does nothing at all and every spec here fails at the first `connected-indicator`.

import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PLATFORM_API = process.env.PLATFORM_API_URL ?? 'http://localhost:13001';
export const VIDEO_ENDPOINT = process.env.VIDEO_ENDPOINT ?? 'http://localhost:3901';

/**
 * The eight dev personas `useAuth.ts` knows, and the display name each one
 * carries. Mirrored rather than imported: this file runs in the Playwright
 * process and importing app source would drag Vite's `import.meta.env` in.
 * `DEV_NAMES` in useAuth.ts is the original; if it ever changes, the name
 * assertions in these specs fail loudly rather than silently matching nothing.
 */
export const PERSONAS = {
  alice: 'Alice Chen',
  bob: 'Bob Martinez',
  carol: 'Carol Johnson',
  dave: 'Dave Williams',
  eve: 'Eve Thompson',
  frank: 'Frank Davis',
  grace: 'Grace Wilson',
  hank: 'Hank Anderson',
} as const;

export type Persona = keyof typeof PERSONAS;

/** One run's isolation suffix. Short, lowercase, `[a-z0-9]` — see the `?as=` regex in useAuth. */
export function runNonce(): string {
  return Math.random().toString(36).replace(/[^a-z0-9]/g, '').slice(0, 6).padEnd(6, 'x');
}

/** The `?as=` value for this persona in this run. */
export function asParam(persona: Persona, nonce: string): string {
  return `e2e-${persona}-${nonce}`;
}

/**
 * The auth subject `useAuth` will mint for that `?as=` value.
 *
 * Knowing this WITHOUT opening the browser is what lets a spec derive a DM
 * channel (`?dm=<subject>`) and mint a matching bearer for REST setup.
 */
export function subjectFor(persona: Persona, nonce: string): string {
  return `dev-${asParam(persona, nonce)}`;
}

/**
 * The organization claim the browser's dev identity carries.
 *
 * `mintDevIdentitySub` reads `import.meta.env.VITE_DEV_ORGANIZATION_ID` and
 * falls back to `dev-org`. This process is not Vite, so the same value is
 * taken from the environment, then from `frontend/.env.local` (which is where
 * Vite would have read it), then the same fallback.
 */
function devOrganizationId(): string {
  const fromEnv = process.env.VITE_DEV_ORGANIZATION_ID;
  if (fromEnv) return fromEnv;
  try {
    const envLocal = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '.env.local'),
      'utf8',
    );
    const m = /^\s*VITE_DEV_ORGANIZATION_ID\s*=\s*"?([^"\n#]+)"?/m.exec(envLocal);
    if (m?.[1]?.trim()) return m[1].trim();
  } catch {
    // no .env.local — Vite would fall back too
  }
  return 'dev-org';
}

/**
 * A dev bearer for that subject, byte-identical to the one the browser tab
 * will carry.
 *
 * Same construction as `mintDevIdentitySub` in useAuth.ts: alg-none header,
 * unpadded base64 payload, the literal signature "dev". The gateway and
 * platform-api both run with dev auth in this stack and read the claims
 * without verifying, which is what makes REST setup from the test possible.
 *
 * `org_id` is load-bearing. platform-api scopes rooms, lobbies and recordings
 * by the token's organization claim; a token without one is placed in a
 * different org from the browser tab, so a room this token creates over REST
 * is one the tab cannot find — `POST /api/rooms/:slug/join` answers 404 and
 * no call ever opens. That is not an access bug; it is exactly what a
 * stranger from another org should see. The claim was added to the browser's
 * token in 3a57945f (2026-09-19) after this helper was written.
 */
export function devToken(persona: Persona, nonce: string): string {
  const [first, last] = PERSONAS[persona].split(' ');
  const payload = Buffer.from(
    JSON.stringify({
      sub: subjectFor(persona, nonce),
      email: `${first.toLowerCase()}.${last.toLowerCase()}@local.dev`,
      given_name: first,
      family_name: last,
      org_id: devOrganizationId(),
      exp: 9999999999,
    }),
  )
    .toString('base64')
    .replace(/=/g, '');
  return `eyJhbGciOiJub25lIn0.${payload}.dev`;
}

export interface Person {
  page: Page;
  context: BrowserContext;
  persona: Persona;
  /** `dev-e2e-<persona>-<nonce>` — this tab's authenticated userId. */
  subject: string;
  /** Just the name, without the `(@handle)` the directory may append. */
  displayName: string;
  /** Bearer for REST calls made AS this person. */
  token: string;
  /** Identifies this document load — see `assertNoReload`. */
  bootId: string;
}

/**
 * Stamped before any app code runs, so a Vite full-reload can be reported as a
 * reload rather than as the feature losing everything.
 *
 * Two agents working in this tree will trigger dev-server reloads constantly,
 * and a reload drops the socket, the Y.Doc and any call. Without this, that is
 * indistinguishable from the failure each of these specs is looking for.
 */
const BOOT_STAMP = `window.__bootId = Math.random().toString(36).slice(2, 10);`;

async function bootId(page: Page): Promise<string> {
  return page.evaluate(() => (window as unknown as { __bootId?: string }).__bootId ?? 'unknown');
}

/** Refuses to trust a reading taken across a page reload. */
export async function assertNoReload(person: Person, what: string): Promise<void> {
  const now = await bootId(person.page);
  expect(
    now,
    `${person.persona}'s tab RELOADED during "${what}" (${person.bootId} → ${now}), so this run ` +
      `measured nothing. Almost always the Vite dev server full-reloading on a frontend source ` +
      `change — re-run on a quiet tree.`,
  ).toBe(person.bootId);
}

export interface OpenOptions {
  /** Path to land on, WITHOUT the `as` param — it is appended here. */
  path?: string;
  /** getUserMedia permissions. Only the call specs need these. */
  permissions?: string[];
  /** Extra init script, e.g. seeding a localStorage preference. */
  initScript?: string;
}

/**
 * Open one person's browser and wait until their gateway socket is up.
 *
 * Readiness is `connected-indicator`, not "the page painted": every feature
 * below rides the socket, and a spec that starts clicking before it is up
 * measures the reconnect rather than the feature.
 */
export async function openAs(
  browser: Browser,
  persona: Persona,
  nonce: string,
  opts: OpenOptions = {},
): Promise<Person> {
  const context = await browser.newContext(
    opts.permissions ? { permissions: opts.permissions } : {},
  );
  await context.addInitScript(BOOT_STAMP);
  if (opts.initScript) await context.addInitScript(opts.initScript);
  const page = await context.newPage();

  const path = opts.path ?? '/';
  const sep = path.includes('?') ? '&' : '?';
  await page.goto(`${path}${sep}as=${asParam(persona, nonce)}`, {
    waitUntil: 'domcontentloaded',
  });
  await expect(
    page.getByTestId('connected-indicator'),
    `${persona}: the gateway socket never came up. Is the gateway on :18080, and is ` +
      `VITE_DEV_BYPASS_AUTH=true set in frontend/.env.local?`,
  ).toBeVisible({ timeout: 45_000 });

  return {
    page,
    context,
    persona,
    subject: subjectFor(persona, nonce),
    displayName: PERSONAS[persona],
    token: devToken(persona, nonce),
    bootId: await bootId(page),
  };
}

export async function closeAll(...people: Array<Person | undefined>): Promise<void> {
  await Promise.allSettled(people.map((p) => p?.context.close()));
}

/**
 * A regex that matches this person's name however the directory decided to
 * label them.
 *
 * `usePeopleDirectory` appends ` (@handle)` when two entries share a display
 * name, and in every e2e run they DO — the ephemeral `dev-e2e-hank-…` and the
 * static `dev-hank` are both "Hank Anderson". Asserting equality here would
 * fail on a working app; asserting a bare `toContainText('Hank')` would pass
 * on a broken one that printed a raw id containing the handle. This is the
 * middle: the name, at a word boundary.
 */
export function namePattern(person: Pick<Person, 'displayName'>): RegExp {
  return new RegExp(person.displayName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b');
}

/**
 * Ask platform-api which lobbies are LIVE, exactly as `useLiveLobbies` does.
 *
 * Used to separate two claims that a UI assertion collapses: "the broadcast is
 * actually on the air" and "the conversation list is showing it". When the
 * badge never appears, this says which half broke.
 *
 * The route probes each candidate channel against the SFU before answering —
 * session rows leak, so an unprobed list marks every room that ever hosted a
 * call as live, permanently. That probe is also why the answer can lag a
 * call's start by several seconds.
 */
export async function liveLobbies(token: string): Promise<string[]> {
  const res = await fetch(`${PLATFORM_API}/api/video/sessions/live`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) return [];
  const body = (await res.json()) as { lobbies?: Array<{ lobbyName?: string }> };
  return (body.lobbies ?? []).map((l) => l.lobbyName ?? '').filter(Boolean);
}

/** Poll `liveLobbies` until `lobbyName` shows up, or say what it did see. */
export async function waitForLiveLobby(
  token: string,
  lobbyName: string,
  timeoutMs = 90_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let last: string[] = [];
  while (Date.now() < deadline) {
    last = await liveLobbies(token);
    if (last.includes(lobbyName)) return;
    await new Promise((r) => setTimeout(r, 2_000));
  }
  throw new Error(
    `platform-api never reported "${lobbyName}" live within ${timeoutMs}ms — so the BROADCAST ` +
      `never started, and nothing downstream of it (the badge, the Watch button, the stage) ` +
      `could have worked either. Last answer from GET /api/video/sessions/live: ` +
      `[${last.join(', ')}]. Check LVS on ${VIDEO_ENDPOINT}.`,
  );
}

/**
 * Create an org-visible room over REST, as `persona`.
 *
 * Over REST rather than through the UI because the room's SETTINGS are the
 * point: `startCall` deliberately ignores its `audioOnly` argument for a room —
 * the room decides, and entering one does not get to redefine it. The only way
 * to guarantee an audio-only call is to create an audio-only room, and the New
 * Room dialog does not offer that switch.
 *
 * `visibility: 'org'` so every other person in the run sees it in their rail
 * without being enrolled.
 */
export async function createAudioOnlyRoom(token: string, name: string): Promise<string> {
  const res = await fetch(`${PLATFORM_API}/api/rooms`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      name,
      visibility: 'org',
      settings: { audioOnly: true, recordingEnabled: false },
    }),
  });
  const body = await res.text();
  if (res.status !== 201) {
    throw new Error(
      `could not create the room this spec broadcasts from: POST ${PLATFORM_API}/api/rooms ` +
        `→ ${res.status} ${body}. A 429 here means the per-user create limit (5/hour) was hit, ` +
        `which should be impossible on a fresh per-run subject.`,
    );
  }
  const room = (JSON.parse(body) as { room?: { slug?: string } }).room;
  if (!room?.slug) throw new Error(`room created but carried no slug: ${body}`);
  return room.slug;
}
