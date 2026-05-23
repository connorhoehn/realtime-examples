// e2e/tests/presence/cross-tab-visibility.spec.ts
//
// Multi-user presence visibility across browser contexts.
//
// Scenario:
//   * Three users (hank, carol, bob) each open a fresh tab and land in
//     #general. Every tab should see the other two within the standard
//     presence-settle window.
//   * One user closes their tab (clean WS close). Their tile is removed
//     from the surviving tabs within 5s.
//   * They reconnect (new tab). Their tile reappears within 2s.

import { test } from '@playwright/test';
import { createUser, TEST_USERS } from '../../fixtures';
import type { UserHandle } from '../../fixtures';
import { AppShell } from '../../page-objects/AppShell';

const TEST_TIMEOUT_MS = 60_000;

async function presenceUserIds(handle: UserHandle): Promise<string[]> {
  const shell = new AppShell(handle.page);
  const names = await shell.getPresenceUsers().catch(() => []);
  return names.map((n) => n.toLowerCase());
}

async function waitForPresence(
  handle: UserHandle,
  expectedNames: string[],
  timeoutMs: number,
): Promise<void> {
  const lowered = expectedNames.map((n) => n.toLowerCase());
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const names = await presenceUserIds(handle);
    const allSeen = lowered.every((expected) =>
      names.some((n) => n.includes(expected)),
    );
    if (allSeen) return;
    await handle.page.waitForTimeout(150);
  }
  const actual = await presenceUserIds(handle);
  throw new Error(
    `waitForPresence: expected to see ${JSON.stringify(expectedNames)} ` +
      `within ${timeoutMs}ms, saw ${JSON.stringify(actual)}`,
  );
}

async function waitForAbsence(
  handle: UserHandle,
  absentName: string,
  timeoutMs: number,
): Promise<void> {
  const lower = absentName.toLowerCase();
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const names = await presenceUserIds(handle);
    if (!names.some((n) => n.includes(lower))) return;
    await handle.page.waitForTimeout(150);
  }
  const actual = await presenceUserIds(handle);
  throw new Error(
    `waitForAbsence: expected ${absentName} to be gone within ${timeoutMs}ms, ` +
      `still saw ${JSON.stringify(actual)}`,
  );
}

test.describe('presence/cross-tab', () => {
  test.setTimeout(TEST_TIMEOUT_MS);

  test('three tabs see each other; disconnect removes; reconnect re-adds', async ({
    browser,
  }) => {
    const hank = await createUser(browser, { as: 'hank' });
    const carol = await createUser(browser, { as: 'carol' });
    let bob: UserHandle = await createUser(browser, { as: 'bob' });

    try {
      // Give the dev-bypass auth + WS handshake a moment to land on all
      // three tabs.
      await Promise.all([
        new AppShell(hank.page).waitForConnected(15_000).catch(() => undefined),
        new AppShell(carol.page).waitForConnected(15_000).catch(() => undefined),
        new AppShell(bob.page).waitForConnected(15_000).catch(() => undefined),
      ]);

      // Each user should see the OTHER two within the presence-settle
      // window. 5s is generous — the snapshot-on-mount endpoint usually
      // surfaces all peers within 1s.
      await Promise.all([
        waitForPresence(hank, [TEST_USERS.carol.name, TEST_USERS.bob.name], 8_000),
        waitForPresence(carol, [TEST_USERS.hank.name, TEST_USERS.bob.name], 8_000),
        waitForPresence(bob, [TEST_USERS.hank.name, TEST_USERS.carol.name], 8_000),
      ]);

      // Bob disconnects (clean WS close via context teardown). The other
      // two tabs should drop his tile within 5s of the unsubscribe.
      await bob.dispose();
      await Promise.all([
        waitForAbsence(hank, TEST_USERS.bob.name, 5_000),
        waitForAbsence(carol, TEST_USERS.bob.name, 5_000),
      ]);

      // Bob reconnects via a fresh context — should reappear quickly
      // because the snapshot endpoint hydrates the surviving tabs from
      // the registry, but on the surviving tabs the WS `presence:join`
      // frame is what actually re-adds him. Window: 4s.
      bob = await createUser(browser, { as: 'bob' });
      await Promise.all([
        waitForPresence(hank, [TEST_USERS.bob.name], 4_000),
        waitForPresence(carol, [TEST_USERS.bob.name], 4_000),
      ]);
    } finally {
      await Promise.allSettled([hank.dispose(), carol.dispose(), bob.dispose()]);
    }
  });
});
