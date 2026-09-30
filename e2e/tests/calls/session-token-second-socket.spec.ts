// e2e/tests/calls/session-token-second-socket.spec.ts
//
// One socket per clientId. The gateway restores a clientId from a
// `?sessionToken=` on connect. It used to do that even while the clientId's
// original socket was still open, re-pointing the clientId at the newcomer:
// authorize results, error replies and call frames went to the second socket,
// so the browser's own invite was refused with nothing on its screen, and
// closing the second socket "fixed" it. A duplicated tab (sessionStorage is
// copied with it) or a scratch client that reused the browser's URL was
// enough.
//
// Now a restore is honoured only when the original socket is gone (closed,
// or silent to a protocol ping). A second LIVE socket presenting the token is
// given a fresh clientId instead.
//
//   1. raw sockets: A1 holds a session, A2 presents A1's token, A1 rings B —
//      B rings, B accepts, A1 gets `accepted`; A2 has a distinct clientId.
//   2. browser: a raw socket presenting the page's stored token gets its own
//      clientId, and the page keeps its clientId and stays connected.

import { expect, test } from '@playwright/test';
import { WsClient, type GatewayMessage } from '../../clients';
import { createUser } from '../../fixtures';

const GATEWAY_WS = process.env.GATEWAY_WS_URL ?? 'ws://localhost:18080';

function withToken(token: string): string {
  const u = new URL(GATEWAY_WS);
  u.searchParams.set('sessionToken', token);
  return u.toString();
}

async function sessionOf(ws: WsClient): Promise<{ clientId: string; sessionToken: string; restored: boolean }> {
  const msg = (await ws.waitFor((m) => m.type === 'session', 10_000)) as GatewayMessage & Record<string, unknown>;
  return {
    clientId: String(msg.clientId),
    sessionToken: String(msg.sessionToken),
    restored: msg.restored === true,
  };
}

const callIdOf = (m: GatewayMessage): unknown =>
  ((m.data as Record<string, unknown> | undefined) ?? {}).callId ?? (m as Record<string, unknown>).callId;

test.describe('calls/session-token-second-socket', () => {
  test.setTimeout(60_000);

  test('a second live socket with the same sessionToken gets its own clientId; A1 still rings B and hears accepted', async () => {
    const a1 = await WsClient.connectAs({ userName: 'hank' });
    const bob = await WsClient.connectAs({ userName: 'bob' });
    let a2: WsClient | null = null;
    const callId = `dm:hank-bob-second-socket-${Date.now()}`;
    const lobbyName = callId;
    try {
      const s1 = await sessionOf(a1);
      await sessionOf(bob);

      a2 = await WsClient.connectAs({ userName: 'hank', url: withToken(s1.sessionToken) });
      const s2 = await sessionOf(a2);
      expect(s2.clientId, 'A2 must not take over A1\'s clientId').not.toBe(s1.clientId);
      expect(s2.restored).toBe(false);
      expect(s2.sessionToken).not.toBe(s1.sessionToken);

      a1.call.invite({
        callId,
        lobbyName,
        targetUserIds: [bob.userId],
        callerId: a1.userId,
        callerName: 'Hank',
      });

      await bob.waitFor(
        (m) => (m.action === 'invite' || m.type === 'call:invite') && callIdOf(m) === callId,
        10_000,
      );

      bob.call.accept({
        callId,
        callerId: a1.userId,
        lobbyName,
        targetUserIds: [a1.userId, bob.userId],
      });

      const accepted = await a1.waitFor(
        (m) => (m.action === 'accepted' || m.type === 'call:accepted') && callIdOf(m) === callId,
        10_000,
      );
      expect(accepted).toBeTruthy();

      // A1's invite was never refused on its behalf.
      const a1Errors = a1.drain().filter((m) => m.type === 'error');
      expect(a1Errors, JSON.stringify(a1Errors)).toEqual([]);
    } finally {
      try { a1.call.end({ callId, lobbyName }); } catch { /* ignore */ }
      try { bob.call.end({ callId, lobbyName }); } catch { /* ignore */ }
      await a2?.close();
      await a1.close();
      await bob.close();
    }
  });

  test("a raw socket reusing the page's stored sessionToken does not take the page's clientId", async ({ browser }) => {
    const hank = await createUser(browser, { as: 'hank' });
    let raw: WsClient | null = null;
    try {
      await expect(hank.page.locator('[data-testid="connected-indicator"]')).toBeVisible({ timeout: 20_000 });
      // The wrapper writes the session after the welcome frame and then
      // reconnects with the token in the URL; wait for that to settle.
      await expect
        .poll(() => hank.page.evaluate(() => sessionStorage.getItem('ws_session_token')), { timeout: 10_000 })
        .not.toBeNull();
      await hank.page.waitForTimeout(1_000);
      const stored = await hank.page.evaluate(() => ({
        token: sessionStorage.getItem('ws_session_token') as string,
        clientId: sessionStorage.getItem('ws_client_id') as string,
      }));

      raw = await WsClient.connectAs({ userName: 'hank', url: withToken(stored.token) });
      const s = await sessionOf(raw);
      expect(s.clientId).not.toBe(stored.clientId);
      expect(s.restored).toBe(false);

      // The page keeps its identity and its connection.
      await hank.page.waitForTimeout(1_500);
      const after = await hank.page.evaluate(() => sessionStorage.getItem('ws_client_id'));
      expect(after).toBe(stored.clientId);
      await expect(hank.page.locator('[data-testid="connected-indicator"]')).toBeVisible();
    } finally {
      await raw?.close();
      await hank.dispose();
    }
  });
});
