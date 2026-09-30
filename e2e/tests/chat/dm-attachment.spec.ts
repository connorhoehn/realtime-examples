// GATE: a file sent in a DM lands, shows up everywhere it should, and the
// other member can open it.
//
// Attachments had been failing with a bare "Unable to send" at two layers at
// once: the app's gateway bridge gave useFileUpload no `httpBase`, so the
// root-relative upload URL threw "Invalid URL" before any PUT; and under Tilt
// the gateway's blob dir (/var/lib/gateway-uploads) did not exist and could
// not be created by uid 1001, so the PUT answered 500 EACCES. Nothing covered
// a file send end to end, so neither was noticed.
//
//   1. alice attaches a PNG in her DM with hank and sends it.
//      The PUT /api/uploads/:id is 200 and no send-error alert shows.
//   2. The transcript shows it as an attachment card.
//   3. The DM's Documents tab lists it (a `channel-file` row).
//   4. hank sees the image render, and his download is the same bytes.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { createUserPair, mintDevJwt } from '../../fixtures';

const GATEWAY = 'http://localhost:18080';
const IMAGE = resolve(__dirname, '../../fixtures/sample-image.png');

test.describe('chat/dm-attachment', () => {
  test.setTimeout(120_000);

  test('a PNG sent in a DM uploads, renders, is listed and downloads for the peer', async ({ browser }) => {
    const pair = await createUserPair(browser, { a: { as: 'alice' }, b: { as: 'hank' } });
    try {
      const alice = pair.a.page;
      const hank = pair.b.page;
      const channel = `chat:dm:${[pair.a.userId, pair.b.userId].sort().join(':')}`;
      const name = `dm-attach-${Date.now().toString(36)}.png`;
      const bytes = readFileSync(IMAGE);

      // ── 1. alice sends the file ──────────────────────────────────────
      await alice.goto(`/social/chat/dm/${pair.b.userId}?as=${pair.a.asParam}`);
      const thread = alice.getByTestId('dm-thread');
      await expect(thread).toBeVisible({ timeout: 20_000 });
      const input = thread.locator('[contenteditable="true"]').first();
      await input.click();
      // The paperclip's input only mounts once the composer has focus.
      await thread.locator('input[type="file"][data-testid$="-file-input"]').first()
        .setInputFiles({ name, mimeType: 'image/png', buffer: bytes });

      const put = alice.waitForResponse(
        (r) => r.request().method() === 'PUT' && r.url().startsWith(`${GATEWAY}/api/uploads/`),
        { timeout: 30_000 },
      );
      await input.press('Enter');
      const putRes = await put;
      expect(putRes.status(), `PUT ${putRes.url()} — the gateway did not store the bytes`).toBe(200);
      await expect(thread.locator('[data-testid$="-send-error"]')).toHaveCount(0);

      // ── 2. the transcript shows an attachment card ───────────────────
      const card = thread.getByTestId('attachment-bubble').filter({ hasText: name }).or(
        thread.getByTestId('attachment-bubble').filter({ has: alice.locator(`img[alt="${name}"]`) }),
      );
      await expect(card.first(), 'no attachment card in the transcript').toBeVisible({ timeout: 20_000 });

      // The persisted message cites the upload.
      const aliceTok = mintDevJwt(pair.a.asParam);
      const histRes = await fetch(`${GATEWAY}/api/chat/channel/${encodeURIComponent(channel)}/history`, {
        headers: { Authorization: `Bearer ${aliceTok.idToken}` },
      });
      expect(histRes.status).toBe(200);
      const hist = (await histRes.json()) as { messages: Array<{ metadata?: { attachments?: Array<{ name: string; url: string }> } }> };
      const attachment = hist.messages.flatMap((m) => m.metadata?.attachments ?? []).find((a) => a.name === name);
      expect(attachment, 'message history has no attachment with the sent name').toBeTruthy();

      // ── 3. the Documents tab lists it ────────────────────────────────
      await alice.getByTestId('dm-thread-tab-documents').click();
      await expect(
        alice.getByTestId('channel-file').filter({ hasText: name }),
        'Documents tab does not list the sent file',
      ).toBeVisible({ timeout: 15_000 });

      // ── 4. hank can open and download it ─────────────────────────────
      // The card fetches the bytes with hank's own bearer (the upload GET is
      // tenant-scoped by the token's org, which mintDevJwt does not carry —
      // so the proof is the browser's download, not a minted-token fetch).
      const fileId = new URL(attachment!.url, GATEWAY).pathname.split('/').pop()!;
      const download = hank.waitForResponse(
        (r) => r.request().method() === 'GET' && r.url().includes(`/api/uploads/${fileId}`),
        { timeout: 30_000 },
      );
      await hank.goto(`/social/chat/dm/${pair.a.userId}?as=${pair.b.asParam}`);
      const hankImg = hank.getByTestId('dm-thread').getByTestId('attachment-bubble-image').last();
      await expect(hankImg).toBeVisible({ timeout: 20_000 });
      await expect.poll(() => hankImg.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth), {
        message: 'hank sees the card but the image never loaded',
        timeout: 15_000,
      }).toBeGreaterThan(0);

      const dl = await download;
      expect(dl.status(), `hank GET ${dl.url()}`).toBe(200);
      expect((await dl.body()).equals(bytes), 'downloaded bytes differ from the upload').toBe(true);
    } finally {
      await pair.disposeAll();
    }
  });
});
