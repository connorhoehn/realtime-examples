// frontend/e2e/shared-document-author.spec.ts
//
// Does a document card in a conversation credit its AUTHOR, or whoever
// happened to share it?
//
// ## Why this spec exists
//
// This regressed once and was caught by eye (1ce27b23). The share carried no
// author at all, so `ChatPanel` filled the "Created by" label from the message
// SENDER — which is right for the doc editor's own share menu, where the
// sender usually is the author, and wrong for the conversation's share picker,
// where picking someone else's page is the entire point. The picker listed
// "Eve Thompson" and the card it posted read "Created by Hank Anderson".
//
// Nothing in a unit test sees that. `composeDocumentShare` is pure and is
// tested; `DocumentActivityCard` is a library component and is tested. The bug
// lived in the JOIN — `MessagesPage.shareDocumentHere` did not put `createdBy`
// into the metadata, so both halves were individually correct and the pair was
// wrong. It takes three people and a real gateway to see it:
//
//   Eve   writes the document. Never shares it, never opens the conversation.
//   Hank  shares it into a DM. He is the SENDER, and the wrong answer.
//   Bob   reads the thread. He is neither, which is why he is here — a card
//         that is right for the sharer and wrong for everyone else would pass
//         a two-person version of this test.
//
// ## The two places the same fact is rendered
//
// Both are asserted, because they failed differently: the PICKER row was
// already right before the fix (it reads `docsDomain.documents` directly) and
// the CARD was wrong (it read the message). A spec that only checked the
// picker would have been green through the whole regression.
//
// ## Environment
//
//   frontend      http://localhost:15174   (PLAYWRIGHT_BASE_URL)
//   gateway       ws://localhost:18080
//
// No calls, no media, no LVS. This one runs in the plain `chromium` project.
//
// Run it alone, with retries off:
//   NODE_OPTIONS=--max-old-space-size=6144 \
//     npx playwright test e2e/shared-document-author.spec.ts \
//       --project=chromium --retries=0 --workers=1

import { test, expect, type Locator } from '@playwright/test';
import {
  assertNoReload,
  closeAll,
  namePattern,
  openAs,
  runNonce,
  subjectFor,
  type Person,
} from './helpers/twoPeople';

const NONCE = runNonce();
const DOC_TITLE = `Eve's brief ${NONCE}`;

/**
 * The "Created by …" / "… editing now" line on a document card.
 *
 * DocumentActivityCard renders ONE line for both facts and presence wins:
 * while anybody has the document open it reads "Eve Thompson editing now" and
 * the author is not shown at all. That is correct product behaviour and a
 * booby-trap for this spec, so the setup below gets Eve out of the editor and
 * every assertion here waits for `data-editing` to be absent before reading
 * the line. See `waitForAuthorLine`.
 */
function cardIn(scope: Locator): Locator {
  return scope.getByTestId('document-activity-card');
}

/**
 * Wait until a card is showing its AUTHOR line rather than its presence line,
 * then return that line's text.
 *
 * Polls rather than sleeping: presence is refreshed on a 10s interval
 * (`PRESENCE_POLL_INTERVAL_MS` in useDocuments.ts), so how long it takes Eve's
 * departure to reach the other two clients is a property of the stack, not a
 * number this spec should guess.
 */
async function waitForAuthorLine(card: Locator, who: string): Promise<string> {
  await expect(
    card,
    `${who}: the card is still showing "N editing now" — somebody still has the document open, ` +
      `so the "Created by" line this spec is about was never rendered. Presence refreshes every ` +
      `10s; if this never clears, check that Eve actually navigated out of the editor.`,
  ).not.toHaveAttribute('data-editing', 'true', { timeout: 45_000 });
  return (await card.innerText()).trim();
}

test.describe.configure({ mode: 'serial' });

test.describe('a document shared into a conversation', () => {
  // Three browser contexts, a document created over the real CRDT service, and
  // a share that has to travel gateway → transcript → two other clients.
  test.setTimeout(180_000);

  let eve: Person;
  let hank: Person;
  let bob: Person;

  test.beforeAll(async ({ browser }) => {
    // Hank and Bob's DM is addressed by USER ID, which the helper can compute
    // before either tab exists. `?dm=<subject>` makes MessagesPage derive the
    // deterministic `chat:dm:<sorted ids>` channel and open it, so neither
    // person has to find the other in a picker.
    const hankId = subjectFor('hank', NONCE);
    const bobId = subjectFor('bob', NONCE);

    eve = await openAs(browser, 'eve', NONCE, { path: '/documents' });
    hank = await openAs(browser, 'hank', NONCE, { path: `/social/chat?dm=${bobId}` });
    bob = await openAs(browser, 'bob', NONCE, { path: `/social/chat?dm=${hankId}` });

    // ── Eve writes the document ──────────────────────────────────────────
    //
    // Through the New Document modal rather than by poking `createDocument`:
    // the modal is what a person uses, and the SHAPE it picks ("Page", the
    // default) is what decides which of the editor's two branches opens. A
    // document conjured another way would be a different document.
    await eve.page.getByTestId('new-document-btn').click();
    await expect(eve.page.getByTestId('doc-shape-page')).toBeVisible({ timeout: 20_000 });
    await eve.page.getByTestId('doc-shape-page').click();
    await eve.page.getByTestId('new-doc-title').fill(DOC_TITLE);
    await eve.page.getByTestId('new-doc-submit').click();

    // Creating from the workspace navigates INTO the new document
    // (DocumentsDomainProvider.onCreatedHere), which is also what makes Eve an
    // active editor of it.
    await expect(eve.page).toHaveURL(/\/documents\/[^/]+$/, { timeout: 30_000 });
    await expect(eve.page.getByTestId('document-editor-page')).toBeVisible({ timeout: 30_000 });

    // …and then Eve LEAVES. She stays connected — the people directory
    // resolves an ephemeral e2e subject only from the presence roster, so a
    // closed tab would turn "Created by Eve Thompson" into "Created by
    // dev-e2e-eve-…" and this spec would fail for the wrong reason. She just
    // stops holding the document open, so the card can show an author line at
    // all.
    // Navigate rather than click: "Documents" in the chrome is a LINK, not a
    // button, so a button-role query matches nothing and fails in setup —
    // which reads like the feature is broken when only the selector is.
    await eve.page.goto('/documents');
    await expect(eve.page).toHaveURL(/\/documents$/, { timeout: 20_000 });
  });

  test.afterAll(async () => {
    await closeAll(eve, hank, bob);
  });

  // ── 1. The picker already knew ──────────────────────────────────────────
  //
  // Asserted first and separately because it was NEVER broken: the picker
  // reads `docsDomain.documents` and resolves the creator through the people
  // directory. If this fails, the problem is upstream of the share entirely —
  // the document did not reach Hank's client, or Eve is not resolvable — and
  // the card assertion below would fail for a reason that has nothing to do
  // with the bug this spec exists for.
  test("the share picker lists Eve's document under Eve's name", async () => {
    await hank.page.getByTestId('share-document-open').click();

    const picker = hank.page.getByTestId('share-document-picker');
    await expect(picker).toBeVisible({ timeout: 20_000 });

    const row = picker.getByTestId('channel-document').filter({ hasText: DOC_TITLE });
    await expect(
      row,
      `Hank's share picker never listed "${DOC_TITLE}". The document list is broadcast to every ` +
        `client, so this means the create did not land, or Hank's socket missed it.`,
    ).toHaveCount(1, { timeout: 30_000 });

    const meta = (await row.innerText()).trim();
    expect(meta, `picker row read: ${meta}`).toMatch(namePattern(eve));
    expect(meta, `picker row credited the wrong person: ${meta}`).not.toMatch(/Hank/);
    // A row that says "Created by dev-e2e-eve-ab12cd" has leaked the store's
    // key where a person belongs — the same failure as printing "pinned by
    // dev-bob", and it would satisfy a naive name check.
    expect(meta, `picker row printed a raw user id: ${meta}`).not.toMatch(/dev-e2e-/);

    await assertNoReload(hank, 'opening the share picker');
  });

  // ── 2. The card the share POSTS ─────────────────────────────────────────
  //
  // The regression itself. Hank picks Eve's document; the card that lands in
  // the transcript must say Eve.
  test('the card Hank posts credits Eve, not Hank', async () => {
    const picker = hank.page.getByTestId('share-document-picker');
    await expect(picker).toBeVisible();

    // The panel's row action IS the pick — see ShareDocumentPicker: `onOpen`
    // is wired to `onPick` there, so "Open" means "put this in the thread".
    await picker
      .getByTestId('channel-document')
      .filter({ hasText: DOC_TITLE })
      .getByRole('button', { name: `Open ${DOC_TITLE}` })
      .click();

    await expect(picker).toBeHidden({ timeout: 15_000 });

    const hankCard = cardIn(hank.page.getByTestId('chat-panel-messages')).filter({
      hasText: DOC_TITLE,
    });
    await expect(
      hankCard,
      `the share never appeared in Hank's OWN transcript. There is no echo handshake here — the ` +
        `page is already subscribed to this channel, so the transcript is the receipt. No card ` +
        `means the send was rejected (check the 1000-char message cap) or never made the wire.`,
    ).toHaveCount(1, { timeout: 30_000 });

    const line = await waitForAuthorLine(hankCard, 'hank');
    expect(line, `Hank's card read: ${line}`).toMatch(
      new RegExp(`Created by ${eve.displayName}`),
    );
    // The exact regression: the card fell back to the message sender.
    expect(
      line,
      `Hank's card credited the SHARER with writing the document — this is 1ce27b23 all over ` +
        `again. Card text: ${line}`,
    ).not.toMatch(/Created by Hank/);
  });

  // ── 3. …and for the person who is neither ───────────────────────────────
  //
  // Bob is the reader. On his client the message's `displayName` is "Hank
  // Anderson", so if the card is deriving the author from the sender at render
  // time rather than from the share's metadata, THIS is where it shows.
  test('the same card credits Eve for the third person in the thread', async () => {
    const bobCard = cardIn(bob.page.getByTestId('chat-panel-messages')).filter({
      hasText: DOC_TITLE,
    });
    await expect(
      bobCard,
      `the share never reached Bob. The card exists in Hank's own transcript, so the send worked ` +
        `— this is a fan-out failure on the DM channel rather than a share failure.`,
    ).toHaveCount(1, { timeout: 45_000 });

    const line = await waitForAuthorLine(bobCard, 'bob');
    expect(line, `Bob's card read: ${line}`).toMatch(new RegExp(`Created by ${eve.displayName}`));
    expect(
      line,
      `Bob is being told Hank wrote a document Eve wrote. Card text: ${line}`,
    ).not.toMatch(/Created by Hank/);
    expect(line, `Bob's card printed a raw user id: ${line}`).not.toMatch(/dev-e2e-/);

    await assertNoReload(bob, 'reading the shared card');
  });

  // ── 4. The document is now one of the conversation's ─────────────────────
  //
  // Not the headline claim, but it is the other half of the same commit and it
  // costs one assertion: a shared document belongs to the thread it was put
  // in, not only to the scroll position where the card happens to sit. The
  // Documents tab filtered on `channel === activeChannel` alone, so a shared
  // document lived exactly as long as the transcript scroll.
  test('the conversation now lists the shared document in its Documents tab', async () => {
    // `role=tab`, not a button: the conversation's views are a Tabs strip on
    // the channel header (ConversationSurface), and the app's own left nav has
    // a "Documents" BUTTON that would otherwise win this locator and navigate
    // away from the conversation entirely.
    await bob.page
      .getByTestId('dm-thread')
      .getByRole('tab', { name: /Documents/ })
      .click();

    const tabRow = bob.page
      .getByTestId('channel-documents-panel')
      .getByTestId('channel-document')
      .filter({ hasText: DOC_TITLE });
    await expect(
      tabRow,
      `the Documents tab does not list a document that is sitting in the transcript above it. ` +
        `Those two surfaces disagreeing about the same conversation is the bug mergeChannelDocuments ` +
        `exists to prevent.`,
    ).toHaveCount(1, { timeout: 30_000 });

    const meta = (await tabRow.innerText()).trim();
    expect(meta, `Documents tab row read: ${meta}`).toMatch(namePattern(eve));
  });
});
