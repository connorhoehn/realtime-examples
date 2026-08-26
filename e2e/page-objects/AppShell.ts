import type { Page, Locator } from '@playwright/test';

/**
 * AppShell — high-level wrapper for the persistent app chrome (sidebar
 * navigation, presence list, top header). Selectors lean on roles and
 * accessible names so they survive Tailwind/class refactors. When the
 * frontend grows dedicated data-testids, swap the role-based queries
 * here in one place.
 */
export class AppShell {
  constructor(public readonly page: Page) {}

  /** The root <nav> element of the sidebar. */
  get nav(): Locator {
    return this.page.locator('nav, [role="navigation"]').first();
  }

  /** The top header bar. */
  get header(): Locator {
    return this.page.locator('header, [role="banner"]').first();
  }

  /**
   * Wait until the persistent app chrome is mounted. Returns silently on
   * success; throws if the nav region never appears (which usually means
   * the auth gate didn't resolve).
   */
  async waitForConnected(timeoutMs = 15_000): Promise<void> {
    await this.nav.waitFor({ state: 'visible', timeout: timeoutMs });
  }

  /**
   * Returns the visible room rows in the sidebar. Each row is identified
   * via aria-label or text content — page-object consumers should use
   * getVisibleRoomNames() to compare against a string list.
   */
  getRoomsList(): Locator {
    // The sidebar room list renders as <button> or <a> children of the
    // primary <nav>; channel rows include text content. RoomsSidebar.ts
    // narrows further when a dedicated data-testid lands.
    return this.nav.locator('[data-testid="room-row"], [role="listitem"]');
  }

  async getVisibleRoomNames(): Promise<string[]> {
    const rows = this.getRoomsList();
    const count = await rows.count();
    const names: string[] = [];
    for (let i = 0; i < count; i++) {
      const txt = (await rows.nth(i).innerText()).trim();
      if (txt) names.push(txt);
    }
    return names;
  }

  /**
   * Clicks a channel/room row by accessible name. Matches on partial text
   * so callers can pass "general" and hit "# general".
   */
  async clickChannel(name: string): Promise<void> {
    const row = this.nav.getByText(name, { exact: false }).first();
    await row.waitFor({ state: 'visible', timeout: 10_000 });
    await row.click();
  }

  /**
   * Returns presence-list user names for the currently-active channel.
   *
   * The sidebar roster is the canonical surface: one `presence-row` per
   * HUMAN (collapsed by userId — see collapseByUser in usePresence.ts), each
   * carrying `data-presence-name` / `data-presence-user-id`. The older
   * PresenceAvatars selectors are kept as a fallback for pages that render
   * the ui-components tile strip instead.
   */
  async getPresenceUsers(): Promise<string[]> {
    const rows = await this.page
      .$$eval('[data-testid="presence-row"]', (els) =>
        els.map((el) => el.getAttribute('data-presence-name') ?? ''),
      )
      .catch(() => [] as string[]);
    if (rows.some(Boolean)) return rows.filter(Boolean);

    const tiles = this.page.locator(
      '[data-testid="presence-avatar"], [aria-label*="online"], [data-presence-user]'
    );
    const count = await tiles.count();
    const out: string[] = [];
    for (let i = 0; i < count; i++) {
      const label =
        (await tiles.nth(i).getAttribute('aria-label')) ??
        (await tiles.nth(i).getAttribute('title')) ??
        (await tiles.nth(i).getAttribute('data-presence-user')) ??
        '';
      if (label) out.push(label);
    }
    return out;
  }

  /** Presence rows as {name, userId} — one per human. */
  async getPresenceRows(): Promise<Array<{ name: string; userId: string }>> {
    return this.page
      .$$eval('[data-testid="presence-row"]', (els) =>
        els.map((el) => ({
          name: el.getAttribute('data-presence-name') ?? '',
          userId: el.getAttribute('data-presence-user-id') ?? '',
        })),
      )
      .catch(() => []);
  }

  /** Click the dark-mode toggle (aria-label="Toggle dark mode"). */
  async toggleDarkMode(): Promise<void> {
    await this.page.getByRole('button', { name: /toggle dark mode/i }).click();
  }
}
