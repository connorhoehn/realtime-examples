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

import type { Page } from '@playwright/test';
import { WsClient } from '../clients/wsClient';
import { TEST_USERS } from './dataSeeds';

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
