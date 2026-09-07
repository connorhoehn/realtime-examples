// frontend/e2e/chat-attachment-two-people.spec.ts
//
// Bob sends a photo with NO caption. Does it arrive, and does it render for
// Hank from HANK's credentials?
//
// ## Why this spec exists
//
// This path had two independent, silent breaks at once (7f3fdca6), and both
// are invisible from the sender's seat:
//
//   • **A photo with no caption posted nothing.** The gateway's ChatService
//     rejected any message with empty text — so an attachment-only message,
//     the ordinary way anyone sends a picture, was refused. From the sending
//     end it looked like nothing happened at all: the file uploaded and was
//     stored, the composer cleared, and the error came back on a channel the
//     sender's UI does not render.
//   • **Every thumbnail was a broken image.** The descriptor's `url` is the
//     gateway's AUTHENTICATED download route, and a browser sends no
//     credential of any kind for `<img src>`. ui-components documents this on
//     `ChatAttachment.url`; the app handed over the raw URL anyway, with a
//     comment claiming there was nothing to resolve.
//
// So this spec is deliberately about the RECEIVER. The sender's own bubble
// proves almost nothing: the uploader has the bytes, and an implementation
// that renders from a local object URL or a data preview would look perfect on
// the sending side while every other person in the thread saw a broken image.
//
// ### The caption-less part is load-bearing
//
// Sending "here you go" plus a photo exercises a different gateway branch —
// the message has text, so the empty-text rejection never fires. The first
// break above only reproduces when the message body is genuinely empty, which
// is why the composer below is never typed into.
//
// ### What "from their own credentials" is asserted as
//
// A resolved `blob:` src on Hank's `<img>`, with a non-zero `naturalWidth`.
// `blob:` means `useAuthedAttachmentSrc` fetched the bytes with Hank's bearer
// and handed the browser an object URL; a src still pointing at
// `/api/uploads/...` is the raw-URL bug, and a decoded width of zero is the
// 403 arriving as a broken image rather than as an error.
//
// ## Environment
//
//   frontend      http://localhost:15174   (PLAYWRIGHT_BASE_URL)
//   gateway       ws://localhost:18080     — brokers the upload AND serves the bytes
//
// The gateway must have somewhere to put the file. Locally that is
// `FILEUPLOAD_BLOB_DIR`; without it the upload path has failed with a 404, a
// 403, a 500 and a 200-that-stored-nothing at various times, and all four
// present here as "the picture never rendered".
//
// No calls, no media devices. Plain `chromium` project.
//
// Run it alone, with retries off:
//   NODE_OPTIONS=--max-old-space-size=6144 \
//     npx playwright test e2e/chat-attachment-two-people.spec.ts \
//       --project=chromium --retries=0 --workers=1

import { test, expect, type Locator } from '@playwright/test';
import {
  assertNoReload,
  closeAll,
  openAs,
  runNonce,
  subjectFor,
  type Person,
} from './helpers/twoPeople';

const NONCE = runNonce();

/**
 * A real 16×16 PNG, built here rather than read off disk.
 *
 * A fixture file would be one more thing to keep alive, and the bytes matter:
 * `isImageAttachment` branches on the content type, and `naturalWidth > 0`
 * below only means something if the browser can actually decode what was
 * stored and served back. A zero-byte or truncated placeholder would sail past
 * the upload and fail at the `<img>` for a reason that has nothing to do with
 * this feature.
 */
const PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFklEQVR42mN44OBAEmIY1TCqYfhqAADC' +
    'pWAQda64fwAAAABJRU5ErkJggg==',
  'base64',
);
const FILE_NAME = `photo-${NONCE}.png`;

/** Every message bubble in this person's open thread. */
function messages(person: Person): Locator {
  return person.page.getByTestId('chat-panel-messages').getByTestId('chat-message');
}

/** The one message carrying our attachment, addressed by the file's name. */
function attachmentMessage(person: Person): Locator {
  return messages(person).filter({ hasText: FILE_NAME });
}

test.describe.configure({ mode: 'serial' });

test.describe('a caption-less image in a DM', () => {
  // Two contexts, an HTTP upload brokered over the socket, and a message that
  // has to fan out to the other person before anything can be measured.
  test.setTimeout(180_000);

  let bob: Person;
  let hank: Person;

  test.beforeAll(async ({ browser }) => {
    // Both ends open the SAME DM, each addressing the other by userId. The
    // channel is `chat:dm:<sorted ids>` and is derived identically on both
    // clients, so neither has to find the other in a picker first.
    const bobId = subjectFor('bob', NONCE);
    const hankId = subjectFor('hank', NONCE);

    bob = await openAs(browser, 'bob', NONCE, { path: `/social/chat?dm=${hankId}` });
    hank = await openAs(browser, 'hank', NONCE, { path: `/social/chat?dm=${bobId}` });

    for (const p of [bob, hank]) {
      await expect(
        p.page.getByTestId('dm-thread'),
        `${p.persona}'s DM never opened. ?dm=<userId> derives the channel and selects it; if this ` +
          `fails the derivation threw, which for these subjects would mean a ':' crept into a ` +
          `user id.`,
      ).toBeVisible({ timeout: 30_000 });
    }
  });

  test.afterAll(async () => {
    await closeAll(bob, hank);
  });

  // ── 1. A message with no words is still a message ───────────────────────
  test('Bob posts an image with no caption at all', async () => {
    // The hidden input behind the 📎 button. Driving the input rather than the
    // button because the button only opens the OS file dialog, which Playwright
    // cannot see into — the input is the same code path the dialog feeds.
    await bob.page.getByTestId('rich-chat-surface-file-input').setInputFiles({
      name: FILE_NAME,
      mimeType: 'image/png',
      buffer: PNG_BYTES,
    });

    // Send becomes reachable on a staged file alone: `canSend` is
    // `!empty || staged.length > 0`. If this stays disabled, the composer
    // itself refuses caption-less messages and the gateway never gets asked.
    const send = bob.page.getByTestId('rich-chat-surface-send');
    await expect(
      send,
      `the composer will not send a message that is only a file. That is the caption-less case ` +
        `this whole spec is about, and it is being blocked before the wire.`,
    ).toBeEnabled({ timeout: 15_000 });

    // Nothing typed. On purpose — see the header.
    await send.click();

    // The sender's own transcript is the receipt: the page is already
    // subscribed to this channel. A send that the gateway REJECTS produces
    // exactly nothing here, and the error comes back on a channel the sender's
    // UI does not render — which is what made this break silent.
    await expect(
      attachmentMessage(bob),
      `Bob's own transcript never showed the message. The upload may have succeeded and the SEND ` +
        `been refused — the gateway's ChatService used to reject any message with empty text, ` +
        `which is precisely an attachment with no caption (fixed in realtime-modules 0.45.0).`,
    ).toHaveCount(1, { timeout: 60_000 });

    await assertNoReload(bob, 'sending the attachment');
  });

  // ── 2. It reaches the other person ──────────────────────────────────────
  //
  // Separate from the rendering test below so that "the message never arrived"
  // and "the message arrived and the picture is broken" are never reported as
  // the same failure. They have nothing in common: one is chat fan-out, the
  // other is an authenticated byte fetch.
  test('the message arrives in Hank thread as an image attachment', async () => {
    const msg = attachmentMessage(hank);
    await expect(
      msg,
      `the message reached Bob's own transcript but not Hank's — a DM fan-out failure rather ` +
        `than an attachment failure.`,
    ).toHaveCount(1, { timeout: 60_000 });

    // Rendered as a PICTURE, not as the generic file row. `data-attachment-kind`
    // is the component's own reading of the content type, so a descriptor that
    // lost its contentType shows up here rather than as a subtly wrong bubble.
    await expect(
      msg.getByTestId('attachment-bubble'),
      `the attachment arrived but not as an image — check that contentType survived the ` +
        `metadata.attachments round trip.`,
    ).toHaveAttribute('data-attachment-kind', 'image');
  });

  // ── 3. …and renders from Hank's OWN credentials ─────────────────────────
  test("the picture renders for Hank, resolved with Hank's bearer", async () => {
    const img = attachmentMessage(hank).getByTestId('attachment-bubble-image');

    // "Preview unavailable" is a DIFFERENT failure from "Loading image…" and
    // the component keeps them apart deliberately: null means fetched-and-
    // failed, undefined means still trying. Checking for it first turns a 403
    // into its own sentence instead of an image assertion timing out.
    await expect(
      attachmentMessage(hank).getByTestId('attachment-bubble-unavailable'),
      `Hank's client fetched the bytes and was refused. The gateway's /api/uploads/<id> route ` +
        `admits the uploader and members of the upload's channel — a 403 here means Hank is not ` +
        `being counted as a member of the DM the file was uploaded to.`,
    ).toHaveCount(0, { timeout: 45_000 });

    await expect(img, `no <img> ever rendered in Hank's bubble`).toBeVisible({ timeout: 45_000 });

    // The heart of it. `blob:` is proof that the integration layer fetched the
    // bytes with a bearer and handed the browser an object URL. A src still
    // pointing at the download route is the exact bug: an <img> carries no
    // credential, so it comes back 403 and paints nothing.
    await expect
      .poll(async () => (await img.getAttribute('src')) ?? '', {
        timeout: 45_000,
        message:
          'the thumbnail src never became an object URL. A src starting with /api/uploads or ' +
          'http://localhost:18080 means the raw authenticated URL was handed straight to the ' +
          '<img> — useAuthedAttachmentSrc is not in the path.',
      })
      .toMatch(/^blob:/);

    // And it actually decoded. A blob URL over an error body is still a blob
    // URL, and it renders as a broken image with naturalWidth 0.
    const width = await img.evaluate((el) => (el as HTMLImageElement).naturalWidth);
    expect(
      width,
      `Hank's <img> has an object URL but decoded to nothing — the bytes behind it are not the ` +
        `PNG that was uploaded. Most likely the gateway stored nothing (FILEUPLOAD_BLOB_DIR) and ` +
        `served an error body with a 200.`,
    ).toBeGreaterThan(0);

    await assertNoReload(hank, 'rendering the attachment');
  });

  // ── 4. The sender is not a special case ─────────────────────────────────
  //
  // One assertion, because the two sides resolve the picture through the same
  // hook and the sender is the one who could cheat: they hold the file. If
  // Bob's bubble renders from a local blob while Hank's is broken, test 3 has
  // already caught it — this catches the reverse, a resolver that works only
  // for people who did NOT upload.
  test("Bob sees his own picture too, by the same route", async () => {
    const img = attachmentMessage(bob).getByTestId('attachment-bubble-image');
    await expect(img).toBeVisible({ timeout: 45_000 });
    await expect.poll(async () => (await img.getAttribute('src')) ?? '').toMatch(/^blob:/);
    expect(await img.evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  });

  // ── 5. The conversation's Files view agrees with its transcript ─────────
  //
  // Same resolver, second surface — and it was broken separately (5ca5c45b:
  // "the files panel's thumbnails were the chat thumbnails' bug again"). Two
  // views of one conversation disagreeing about whether a file has a preview
  // is how a product starts feeling like two products.
  test('the Files view shows the same picture', async () => {
    await hank.page.getByTestId('dm-thread').getByRole('tab', { name: /Files/ }).click();

    const row = hank.page
      .getByTestId('channel-files-panel')
      .getByTestId('channel-file')
      .filter({ hasText: FILE_NAME });
    await expect(
      row,
      `the file is in the transcript but the conversation's Files view does not list it.`,
    ).toHaveCount(1, { timeout: 30_000 });

    const thumb = row.locator('img').first();
    if (await thumb.count()) {
      await expect
        .poll(async () => (await thumb.getAttribute('src')) ?? '', {
          timeout: 30_000,
          message:
            'the Files panel handed the raw authenticated download URL to an <img> — the chat ' +
            'thumbnails bug, in the second place it lives.',
        })
        .toMatch(/^blob:|^data:/);
    }
  });
});
