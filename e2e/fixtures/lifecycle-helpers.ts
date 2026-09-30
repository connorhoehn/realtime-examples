// e2e/fixtures/lifecycle-helpers.ts
//
// Call-lifecycle helpers used by e2e/tests/calls/* regression suites.
//
// These helpers exist OUT-OF-TREE from fixtures/userContext.ts so the
// stable two-user / three-user factories don't accumulate test-specific
// drift. Anything that's "specific to the call-lifecycle regression
// suite" lives here.
//
// Highlights:
//   - `killWsForTest(page)` — forcibly close the page's WebSocket via the
//     dev-only `window.__wsForTest.close()` shim wired in useWebSocket.ts.
//     Returns a promise that resolves once the shim has been invoked.
//   - `waitForIncomingToast(page, predicate?)` — wait for the
//     [data-testid="incoming-call-toast"] node to appear and (optionally)
//     match a callId/callerId/targeted attribute predicate.
//   - `seedDmCall(hankWs, bobWs, opts)` — common (invite → wait → accept)
//     dance with a unique callId. Returns the callId + lobbyName so the
//     caller can drive end/decline afterwards.
//   - `holdDmCallInLobby(opts)` — extension of seedDmCall that holds the
//     call open for N ms and then ends both sides. Used by the recording
//     specs that need the SFU to flush a segment.

import type { Browser, Page } from '@playwright/test';
import { expect } from '@playwright/test';
import { WsClient } from '../clients/wsClient';
import { TEST_USERS } from './dataSeeds';
import { createUserPair } from './userContext';
import { Hangout } from '../page-objects';
import { mintDevJwt } from './identity';

/**
 * Tell the page's WebSocket to drop. Requires the dev-only
 * `window.__wsForTest.close(code?)` shim in useWebSocket.ts. Returns true
 * if the shim was present and invoked, false if it was missing.
 *
 * @param page  Playwright page handle
 * @param code  Close code passed to the shim (defaults to 4000 — non-1000
 *              so the library treats it as transient and auto-reconnects).
 */
export async function killWsForTest(
  page: Page,
  code: number = 4000,
): Promise<boolean> {
  return await page.evaluate((closeCode) => {
    const shim = (window as unknown as { __wsForTest?: { close: (c?: number) => void } })
      .__wsForTest;
    if (!shim || typeof shim.close !== 'function') return false;
    try {
      shim.close(closeCode);
      return true;
    } catch {
      return false;
    }
  }, code);
}

/**
 * Wait for an [data-testid="incoming-call-toast"] node to appear in the
 * page. Optionally narrow by callId / callerId / targeted (data attrs).
 *
 * Returns the resolved testid+callId snapshot the moment it appears.
 */
export interface IncomingToastSnapshot {
  callId: string | null;
  callerId: string | null;
  targeted: boolean;
}

export async function waitForIncomingToast(
  page: Page,
  opts: { callId?: string; callerId?: string; timeoutMs?: number } = {},
): Promise<IncomingToastSnapshot> {
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const sel = '[data-testid="incoming-call-toast"]';
  const start = Date.now();
  let lastErr: Error | null = null;
  // Poll instead of waitForSelector because we may need to match attrs
  // that aren't part of the selector (and the toast can briefly mount
  // with a different callId in the call-replay scenario).
  while (Date.now() - start < timeoutMs) {
    try {
      const node = page.locator(sel).first();
      if ((await node.count()) > 0) {
        const callId = await node.getAttribute('data-call-id');
        const callerId = await node.getAttribute('data-caller-id');
        const targeted = (await node.getAttribute('data-targeted')) === 'true';
        if (opts.callId && callId !== opts.callId) {
          // Wrong call — keep polling.
          await page.waitForTimeout(150);
          continue;
        }
        if (opts.callerId && callerId !== opts.callerId) {
          await page.waitForTimeout(150);
          continue;
        }
        return { callId, callerId, targeted };
      }
    } catch (e) {
      lastErr = e as Error;
    }
    await page.waitForTimeout(150);
  }
  throw new Error(
    `waitForIncomingToast: no matching toast within ${timeoutMs}ms ` +
      `(callId=${opts.callId ?? '*'}, callerId=${opts.callerId ?? '*'})` +
      (lastErr ? ` lastErr=${lastErr.message}` : ''),
  );
}

/**
 * Seed a one-to-one DM call between two pre-connected WsClients. Returns
 * { callId, lobbyName } so the caller can drive end/decline.
 *
 * If `lobbyName` is omitted, a `dm:<ts>` lobby is minted so concurrent
 * test runs don't trample each other.
 */
export interface SeedDmCallOptions {
  callerKey: 'hank' | 'carol' | 'bob' | 'alice';
  calleeKey: 'hank' | 'carol' | 'bob' | 'alice';
  callerWs: WsClient;
  calleeWs: WsClient;
  /** Lobby name — defaults to `dm:<callerKey>-<calleeKey>-<ts>`. */
  lobbyName?: string;
  /** Skip the wait for the callee's WS-side invite frame. */
  skipWaitForInvite?: boolean;
  /** Skip auto-accept (lets the caller decide when to drive it). */
  skipAutoAccept?: boolean;
  /** Wait timeout for the invite frame (default 8s). */
  waitTimeoutMs?: number;
}

export interface SeedDmCallResult {
  callId: string;
  lobbyName: string;
}

export async function seedDmCall(
  opts: SeedDmCallOptions,
): Promise<SeedDmCallResult> {
  const caller = TEST_USERS[opts.callerKey];
  const callee = TEST_USERS[opts.calleeKey];
  const lobbyName =
    opts.lobbyName ?? `dm:${opts.callerKey}-${opts.calleeKey}-${Date.now()}`;
  const callId = `${lobbyName}-${Date.now()}`;
  const waitTimeoutMs = opts.waitTimeoutMs ?? 8_000;

  opts.callerWs.call.invite({
    callId,
    lobbyName,
    targetUserIds: [callee.userId],
    callerId: caller.userId,
    callerName: caller.name,
  });

  if (!opts.skipWaitForInvite) {
    await opts.calleeWs
      .waitFor((msg) => {
        const data = (msg.data as Record<string, unknown> | undefined) ?? {};
        return (
          (msg.action === 'invite' || msg.type === 'call:invite') &&
          data.callId === callId
        );
      }, waitTimeoutMs)
      .catch(() => {
        /* invite-frame shape drift is non-fatal — the accept still
           routes the call. The caller can still observe a delivery
           failure via the gateway logs / metrics. */
      });
  }

  if (!opts.skipAutoAccept) {
    opts.calleeWs.call.accept({
      callId,
      callerId: caller.userId,
      lobbyName,
      targetUserIds: [caller.userId, callee.userId],
    });
  }

  return { callId, lobbyName };
}

/**
 * Convenience: end a call from both sides idempotently. Catches and
 * suppresses errors so cleanup code can call it freely.
 */
export async function endDmCall(
  callerWs: WsClient,
  calleeWs: WsClient,
  callId: string,
  lobbyName: string,
): Promise<void> {
  try { callerWs.call.end({ callId, lobbyName }); } catch { /* ignore */ }
  try { calleeWs.call.end({ callId, lobbyName }); } catch { /* ignore */ }
}

/**
 * Hold a DM call open for `holdMs`, then end it. The two WsClients must
 * already be connected. Returns { callId, lobbyName } so cleanup code
 * can correlate with backend rows.
 */
export interface HoldDmCallOptions extends SeedDmCallOptions {
  holdMs: number;
}

export async function holdDmCallInLobby(
  opts: HoldDmCallOptions,
): Promise<SeedDmCallResult> {
  const seeded = await seedDmCall(opts);
  await new Promise((resolve) => setTimeout(resolve, opts.holdMs));
  await endDmCall(opts.callerWs, opts.calleeWs, seeded.callId, seeded.lobbyName);
  return seeded;
}

/**
 * Dismiss any incoming-call toasts already showing on a page. The shared
 * dev gateway replays active invites (30s window) to reconnecting users
 * and this suite reuses the same identities across specs, so a spec that
 * needs a CLEAN ringer (its own invite at the queue head) must drain
 * leftovers first — the toast queue is FIFO, and a foreign invite at the
 * head means an "accept" joins the wrong (usually dead) call.
 *
 * Best-effort: clicks decline/dismiss/close up to `maxDismissals` times,
 * then gives up quietly (the caller's own assertions will say the rest).
 */
export async function drainIncomingCallToasts(
  page: Page,
  maxDismissals = 5,
): Promise<number> {
  let dismissed = 0;
  for (let i = 0; i < maxDismissals; i++) {
    const toast = page.locator('[data-testid="incoming-call-toast"]').first();
    if ((await toast.count()) === 0) break;
    const dismissBtn = toast.getByRole('button', {
      name: /(decline|dismiss|ignore|close|✕|x)/i,
    });
    const clicked = await dismissBtn
      .first()
      .click({ timeout: 2_000 })
      .then(() => true)
      .catch(() => false);
    if (!clicked) break;
    dismissed += 1;
    await page.waitForTimeout(250);
  }
  return dismissed;
}

/**
 * Drive a REAL two-browser DM call end-to-end: the caller clicks the
 * presence-list 📞 button for the callee (HangoutDomainProvider.callUser →
 * `dm:<sorted userIds>` lobby, targeted invite), the callee accepts the
 * toast, both publish real (fake-camera) media through the SFU for
 * `holdMs`, then both hang up cleanly.
 *
 * This exists because the WS-only `holdDmCallInLobby` seeds SIGNALING
 * only — no WHIP session ever exists on the SFU, so no recording can be
 * produced. Recording specs MUST use this helper (or an equivalent real
 * browser flow).
 *
 * Returns the deterministic dm: lobbyName so callers can correlate
 * recordings. NOTE: the lobby name is stable across runs (sorted user
 * ids, no timestamp) — recording assertions must therefore filter for
 * rows created AFTER the call started, not just "any row for the lobby".
 */
/**
 * Opts a persona in to having their calls recorded (profile `recordCalls`).
 * A DM call records only when EVERY party has opted in — platform-api's
 * recording decision says `dm-not-opted-in:<ids>` otherwise — so a spec
 * about DM recordings has to consent for both people first.
 */
export async function optInToCallRecording(userName: string): Promise<void> {
  const base = process.env.PLATFORM_API_URL ?? 'http://localhost:13001';
  const id = mintDevJwt(userName);
  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${id.idToken}` };
  const created = await fetch(`${base}/api/profiles`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ displayName: id.displayName, recordCalls: true }),
  });
  if (created.ok) return;
  if (created.status !== 409) {
    throw new Error(`optInToCallRecording(${userName}): POST /api/profiles ${created.status} ${await created.text()}`);
  }
  const updated = await fetch(`${base}/api/profiles`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({ recordCalls: true }),
  });
  if (!updated.ok) {
    throw new Error(`optInToCallRecording(${userName}): PUT /api/profiles ${updated.status} ${await updated.text()}`);
  }
}

export interface RealDmCallResult {
  lobbyName: string;
  /** Wall-clock ms just before the call was initiated. */
  startedAtMs: number;
}

export async function runRealDmCall(
  browser: Browser,
  opts: {
    callerKey: 'hank' | 'carol' | 'bob' | 'alice';
    calleeKey: 'hank' | 'carol' | 'bob' | 'alice';
    holdMs: number;
  },
): Promise<RealDmCallResult> {
  const caller = TEST_USERS[opts.callerKey];
  const callee = TEST_USERS[opts.calleeKey];
  const lobbyName = `dm:${[caller.userId, callee.userId].sort().join(':')}`;
  // A DM call is recorded only with both people's consent.
  await optInToCallRecording(opts.callerKey);
  await optInToCallRecording(opts.calleeKey);
  const startedAtMs = Date.now();

  const pair = await createUserPair(browser, {
    a: { as: opts.callerKey },
    b: { as: opts.calleeKey },
  });
  try {
    const callerHangout = new Hangout(pair.a.page);
    const calleeHangout = new Hangout(pair.b.page);

    // The caller rings from their DM's header (the presence row's
    // "Call <name>" button is gone). A DM call's lobby is the DM's own
    // `dm:<sorted ids>` — `lobbyName` above.
    await callerHangout.openHangout(pair.b);

    // Callee accepts the targeted invite.
    await expect(calleeHangout.acceptButton).toBeVisible({ timeout: 15_000 });
    await calleeHangout.acceptIncomingCall();

    // Both sides see the other's tile — media is genuinely flowing.
    await callerHangout.waitForRemoteCount(1, 20_000);
    await calleeHangout.waitForRemoteCount(1, 20_000);

    // Hold so the SFU's per-peer recording writes real segment bytes.
    await pair.a.page.waitForTimeout(opts.holdMs);

    // Clean hang-up from both sides → recording finalize + compose runs.
    await callerHangout.hangUp();
    await calleeHangout.hangUp();
  } finally {
    await pair.disposeAll();
  }

  return { lobbyName, startedAtMs };
}

/**
 * Pull the gateway's recent `/stats` snapshot. Returns the parsed JSON
 * blob. Tests can dive into `node.connections` / per-service stats to
 * assert that ghost sessions have been evicted.
 *
 * Best-effort: returns `null` on network failure so the caller can
 * decide whether the assertion is hard or advisory.
 */
export async function fetchGatewayStats(
  baseUrl: string = process.env.GATEWAY_HTTP_URL ?? 'http://localhost:18080',
): Promise<Record<string, unknown> | null> {
  try {
    const res = await fetch(`${baseUrl}/stats`);
    if (!res.ok) return null;
    return (await res.json()) as Record<string, unknown>;
  } catch {
    return null;
  }
}
