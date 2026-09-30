import type { Page, Locator } from '@playwright/test';
import { Hangout } from './Hangout';

/**
 * RoomsSidebar — rooms as the app lists them today: rows in the chat rail
 * (`dm-rail`, /social/chat), one per `room:<slug>` conversation, each with
 * a row menu `dm-rail-list-row-menu-room:<slug>`. The `/hangout` room
 * sidebar (`app-sidebar`, `room-row-<slug>`) is gone.
 *
 * Joining a room means entering its call, which today is the room
 * header's call button (Hangout.openRoomCall).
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

  /** The chat rail that lists rooms (and DMs / channels). */
  get sidebar(): Locator {
    return this.page.getByTestId('dm-rail');
  }

  /** The rail row (the `<li>`) for a room, by slug. */
  roomRow(slug: string): Locator {
    return this.page.locator('li', {
      has: this.page.getByTestId(`dm-rail-list-row-menu-room:${slug}`),
    });
  }

  /** Lands on /social/chat when the rail is not on screen, then expands
   *  every "Show N more" so a quiet (new, empty) room is listed. */
  private async showWholeRail(): Promise<void> {
    if ((await this.sidebar.count()) === 0) {
      let as = '';
      try {
        const v = new URL(this.page.url()).searchParams.get('as');
        if (v) as = `?as=${encodeURIComponent(v)}`;
      } catch { /* keep the tab's stored identity */ }
      await this.page.goto(`/social/chat${as}`);
      await this.sidebar.waitFor({ state: 'visible', timeout: 15_000 });
    }
    const more = this.sidebar.getByTestId('conversation-show-more');
    for (let i = 0; i < (await more.count()); i++) {
      const b = more.nth(i);
      if (/^\s*Show \d+ more/i.test((await b.innerText().catch(() => '')) ?? '')) {
        await b.click().catch(() => {});
      }
    }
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
   * Joins an existing room by slug: opens the room's conversation and
   * enters its call from the room header. The call is popped out to the
   * floating overlay, the chrome the room specs read.
   */
  async joinRoom(slug: string): Promise<void> {
    await new Hangout(this.page).openRoomCall(slug);
  }

  /**
   * Returns the member badge for a room — { count, joined }. Tests use
   * this to assert "after Carol joined, Hank's sidebar shows count=2"
   * without depending on the underlying CRDT timing.
   */
  async getRoomBadge(slug: string): Promise<RoomBadge> {
    await this.showWholeRail();
    const row = this.roomRow(slug).first();
    if (!(await row.count())) {
      return { count: 0, joined: false };
    }
    // The rail row carries no occupancy count; a call in the room shows
    // as its LIVE pill. `count` stays for older layouts that exposed
    // `data-room-active-count` / a member-count element.
    const attrCount = await row.getAttribute('data-room-active-count');
    let count = 0;
    if (attrCount !== null) {
      count = Number.parseInt(attrCount, 10) || 0;
    } else {
      const countText =
        (await row
          .locator('[data-testid="room-member-count"], .member-count')
          .first()
          .innerText({ timeout: 1_000 })
          .catch(() => '0')) ?? '0';
      count = Number.parseInt(countText.replace(/[^0-9]/g, ''), 10) || 0;
    }
    const joined =
      (await row.getAttribute('data-joined')) === 'true' ||
      (await row.locator('[data-testid="joined-pill"]').count()) > 0 ||
      /\blive\b/i.test(await row.innerText().catch(() => ''));
    return { count, joined };
  }

  /**
   * Returns visible room rows by their human-readable name. Used by
   * tests that assert a room created in context A appears in context B
   * after the gateway broadcasts the room.created event.
   */
  async getVisibleRooms(): Promise<string[]> {
    await this.showWholeRail();
    return this.sidebar.evaluate((rail) =>
      Array.from(rail.querySelectorAll('[data-testid^="dm-rail-list-row-menu-room:"]')).map((menu) => {
        const slug = (menu.getAttribute('data-testid') ?? '').replace('dm-rail-list-row-menu-room:', '');
        const text = ((menu.closest('li') as HTMLElement | null)?.innerText ?? '').trim().replace(/\s+/g, ' ');
        return `${slug} ${text}`.trim();
      }),
    );
  }
}
