import type { Page, Locator } from '@playwright/test';

/**
 * RoomsSidebar — drives the channels/rooms list in the left sidebar.
 *
 * Each room row exposes a member count badge and a "joined" pill. Tests
 * use getRoomBadge() to assert membership transitions after another user
 * joins via createRoom() / joinRoom().
 */
export interface RoomBadge {
  count: number;
  joined: boolean;
}

export interface CreateRoomOptions {
  name: string;
  audioOnly?: boolean;
  recordingEnabled?: boolean;
}

export class RoomsSidebar {
  constructor(public readonly page: Page) {}

  /** The persistent sidebar nav. Prefers the explicit app-sidebar
   *  testid (which carries the Rooms section), falling back to the
   *  first nav region for older layouts. */
  get sidebar(): Locator {
    const tagged = this.page.locator('[data-testid="app-sidebar"]');
    return tagged;
  }

  /** "+ New room" button (or whatever the FE labels it). */
  get newRoomButton(): Locator {
    return this.sidebar.getByRole('button', {
      name: /(new room|create room|\+ ?room)/i,
    });
  }

  /**
   * Opens the create-room modal and submits with the provided options.
   * Falls back to a permissive name input + submit when the dedicated
   * test ids aren't present.
   */
  async createRoom(opts: CreateRoomOptions): Promise<void> {
    await this.newRoomButton.click();

    const dialog = this.page.locator(
      '[role="dialog"], [data-testid="create-room-dialog"]'
    );
    await dialog.waitFor({ state: 'visible', timeout: 10_000 });

    const nameInput = dialog.getByRole('textbox', { name: /name/i }).first();
    await nameInput.fill(opts.name);

    if (opts.audioOnly) {
      const cb = dialog.getByRole('checkbox', { name: /audio.?only/i });
      if (await cb.count()) await cb.check();
    }
    if (opts.recordingEnabled) {
      const cb = dialog.getByRole('checkbox', { name: /recording/i });
      if (await cb.count()) await cb.check();
    }

    const submit = dialog.getByRole('button', {
      name: /(create|save|add room)/i,
    });
    await submit.click();
    await dialog.waitFor({ state: 'hidden', timeout: 10_000 });
  }

  /**
   * Joins an existing room by slug. The sidebar exposes a clickable row
   * per room — clicking activates the channel and registers presence.
   */
  async joinRoom(slug: string): Promise<void> {
    const row = this.sidebar
      .locator(`[data-room-slug="${slug}"], [data-testid="room-row-${slug}"]`)
      .first();
    if (await row.count()) {
      await row.click();
      return;
    }
    // Fallback: match by visible text.
    await this.sidebar.getByText(slug, { exact: false }).first().click();
  }

  /**
   * Returns the member badge for a room — { count, joined }. Tests use
   * this to assert "after Carol joined, Hank's sidebar shows count=2"
   * without depending on the underlying CRDT timing.
   */
  async getRoomBadge(slug: string): Promise<RoomBadge> {
    const row = this.sidebar
      .locator(`[data-room-slug="${slug}"], [data-testid="room-row-${slug}"]`)
      .first();
    if (!(await row.count())) {
      return { count: 0, joined: false };
    }
    // HangoutRoomRow exposes the live occupancy as the `data-room-active-count`
    // attribute on the row itself (see integrations/realtime-modules/
    // HangoutRoomRow.tsx). Fall back to the legacy inline member-count
    // text for older layouts.
    const attrCount = await row.getAttribute('data-room-active-count');
    let count = 0;
    if (attrCount !== null) {
      count = Number.parseInt(attrCount, 10) || 0;
    } else {
      const countText =
        (await row
          .locator('[data-testid="room-member-count"], .member-count')
          .first()
          .innerText()
          .catch(() => '0')) ?? '0';
      count = Number.parseInt(countText.replace(/[^0-9]/g, ''), 10) || 0;
    }
    const joined =
      (await row.getAttribute('data-joined')) === 'true' ||
      (await row.locator('[data-testid="joined-pill"]').count()) > 0;
    return { count, joined };
  }

  /**
   * Returns visible room rows by their human-readable name. Used by
   * tests that assert a room created in context A appears in context B
   * after the gateway broadcasts the room.created event.
   */
  async getVisibleRooms(): Promise<string[]> {
    const rows = this.sidebar.locator(
      '[data-testid^="room-row"], [data-room-slug]'
    );
    const count = await rows.count();
    const out: string[] = [];
    for (let i = 0; i < count; i++) {
      const txt = (await rows.nth(i).innerText()).trim();
      if (txt) out.push(txt);
    }
    return out;
  }
}
