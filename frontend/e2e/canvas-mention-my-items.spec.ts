// frontend/e2e/canvas-mention-my-items.spec.ts
//
// Somebody @-mentions you in the margin of a page-shaped document. Does My
// Items tell you?
//
// ## Why this spec exists
//
// `useMyMentionsAndTasks` used to walk `sections` and look up each section's
// comments. A canvas document HAS no sections — its comments are anchored to a
// text range and filed under a sentinel key (`UNSECTIONED`, `'__unknown'`) —
// so the loop ran zero times and My Items was permanently empty on every
// page-shaped document. Which is now most of them.
//
// Nothing went red. The panel opened, it said "No mentions or tasks for you",
// and that is exactly what it says when there genuinely are none. The feature
// did not break loudly; it just quietly stopped being true.
//
// The hook is unit-tested (`hooks/__tests__/useMyMentionsAndTasks.test.ts`,
// `doc-editor/__tests__/MyItemsBothShapes.test.tsx`) against hand-written
// comment maps. What those cannot see is the shape of the map a REAL canvas
// comment produces: whether `useDocumentComments` files an anchored comment
// under the sentinel the hook now iterates, whether the comment survives the
// platform-api round trip with its author id and text intact, and whether the
// panel that renders it is even mounted on the canvas branch (it is a
// different mount — `docked`, in the gutter column — from the floating drawer
// the section branch uses).
//
// ## Why three people
//
//   Grace  writes the page. She is mentioned by nobody, and her panel is the
//          control: a "mentions" list that is really "all comments" would
//          light up for her too.
//   Hank   leaves the comment. It names BOTH Bob and himself, so his own
//          panel is the SELF-AUTHORED case — `useMyMentionsAndTasks` skips a
//          comment whose `userId` is yours, because being reminded that you
//          typed your own name is noise. Two people cannot test this: with
//          only an author and a mentionee, the self-skip never fires and a
//          hook that had dropped it would still pass.
//   Bob    is mentioned, and did not write it. He is the one the feature is
//          for.
//
// The single comment naming both Bob and Hank is what makes the three answers
// comparable — same comment, same document, same instant, three different
// verdicts. A separate comment per person would let a bug that files mentions
// against the wrong author still produce a plausible-looking pass.
//
// ⚠️ Hank's case is CURRENTLY BROKEN and is marked `test.fail()`. Writing this
// spec is what found it: the page is handed the per-websocket clientId as its
// `userId`, so the hook's self-authored guard compares a UUID against an auth
// subject and never fires. Full detail on the test itself.
//
// ## Bob opens the document AFTER the comment exists
//
// Deliberately. That is the real journey (you are told you were mentioned, and
// you go and look), and it routes the comment through the REST fetch
// `useDocumentComments` does on mount rather than through the live WS update.
// The mount path is the one that has to work for anyone who was not already
// staring at the page.
//
// ## Environment
//
//   frontend      http://localhost:15174   (PLAYWRIGHT_BASE_URL)
//   gateway       ws://localhost:18080     — the Y.Doc
//   platform-api  http://localhost:13001   — comments are REST + WS, not CRDT
//
// No calls, no media, no LVS. Plain `chromium` project.
//
// Run it alone, with retries off:
//   NODE_OPTIONS=--max-old-space-size=6144 \
//     npx playwright test e2e/canvas-mention-my-items.spec.ts \
//       --project=chromium --retries=0 --workers=1

import { test, expect, type Locator, type Page } from '@playwright/test';
import { assertNoReload, closeAll, openAs, runNonce, type Person } from './helpers/twoPeople';

const NONCE = runNonce();
const DOC_TITLE = `Mention page ${NONCE}`;

/** The sentence Hank will select and hang his remark off. */
const ANCHOR_TEXT = `The staffing plan for ${NONCE} needs a second reader.`;

/**
 * One comment, naming two people.
 *
 * `textMentionsUser` requires `@Display Name` followed by whitespace, end of
 * string, or one of `.!?,;:` — so the names are written the way the app's own
 * mention picker writes them, with a space after. A trailing NONCE keeps the
 * row identifiable in a panel that may also be showing something else.
 */
const COMMENT_TEXT = `@Bob Martinez and @Hank Anderson please review this — ref ${NONCE}`;

/** The contenteditable ProseMirror surface inside the page. */
function body(page: Page): Locator {
  return page.getByTestId('canvas-document-body').locator('.ProseMirror').first();
}

/**
 * Open My Items and return the docked panel.
 *
 * The CANVAS mount is the docked one, in the gutter column beside the page —
 * `my-items-docked`. The section branch renders a floating `Panel` instead and
 * carries no testid at all, so this locator doubles as an assertion that the
 * document really is page-shaped. Toggling is idempotent-unsafe (the control
 * is a toggle), hence the visibility check before clicking.
 */
async function openMyItems(person: Person): Promise<Locator> {
  const panel = person.page.getByTestId('my-items-docked');
  if (!(await panel.isVisible().catch(() => false))) {
    // No testid on this control — see the report accompanying this spec. The
    // count suffix ("My Items (1)") is part of the label, so this is a regex.
    await person.page.getByRole('button', { name: /^My Items/ }).click();
  }
  await expect(
    panel,
    `${person.persona}: the My Items panel never appeared. On a page-shaped document it is the ` +
      `DOCKED mount in the gutter column; if the floating drawer opened instead, this document ` +
      `is section-shaped and the canvas path is not being tested.`,
  ).toBeVisible({ timeout: 20_000 });
  return panel;
}

test.describe.configure({ mode: 'serial' });

test.describe('an @mention in the margin of a page-shaped document', () => {
  // Three browser contexts, a document over the CRDT service, and a comment
  // that has to survive a platform-api round trip.
  test.setTimeout(240_000);

  let grace: Person;
  let hank: Person;
  let bob: Person;
  let docPath = '';

  test.afterAll(async () => {
    await closeAll(grace, hank, bob);
  });

  // ── 1. Grace writes the page ────────────────────────────────────────────
  test('Grace creates a page-shaped document with a sentence to comment on', async ({
    browser,
  }) => {
    grace = await openAs(browser, 'grace', NONCE, { path: '/documents' });

    await grace.page.getByTestId('new-document-btn').click();
    await expect(grace.page.getByTestId('doc-shape-page')).toBeVisible({ timeout: 20_000 });
    await grace.page.getByTestId('doc-shape-page').click();
    await grace.page.getByTestId('new-doc-title').fill(DOC_TITLE);
    await grace.page.getByTestId('new-doc-submit').click();

    await expect(grace.page).toHaveURL(/\/documents\/[^/]+$/, { timeout: 30_000 });
    await expect(grace.page.getByTestId('document-editor-page')).toBeVisible({ timeout: 30_000 });
    await expect(
      grace.page.getByTestId('canvas-document-body'),
      `the document did not open as a page. A section-shaped document files its comments per ` +
        `section, which is the case that never broke — so this spec would be green about the ` +
        `wrong branch.`,
    ).toBeVisible({ timeout: 45_000 });

    docPath = new URL(grace.page.url()).pathname;

    const editor = body(grace.page);
    // The FIRST block, not the editor's centre. `.ProseMirror` fills a
    // 1056px-tall sheet of paper, so a centre click on a nearly empty document
    // lands in whitespace far below the text — the caret goes to the end of
    // the document, which is harmless here and is NOT harmless in the next
    // test, where Home/Shift+End would then select an empty line and leave the
    // Comment button disabled.
    await editor.locator('p').first().click();
    await grace.page.keyboard.type(ANCHOR_TEXT);

    // The text has to reach the other two clients through the CRDT before
    // Hank can select it. Waiting on the text itself rather than on a timer:
    // how long a Y.Doc update takes is a property of the stack.
    await expect(editor).toContainText(ANCHOR_TEXT, { timeout: 20_000 });
  });

  // ── 2. Hank comments, naming Bob and himself ────────────────────────────
  //
  // Its own test so "the comment was never left" is never reported as "My
  // Items missed it" — one is the composer, the other is the panel, and they
  // want different debugging.
  test('Hank anchors a comment on Grace’s sentence naming Bob and himself', async ({
    browser,
  }) => {
    hank = await openAs(browser, 'hank', NONCE, { path: docPath });
    await expect(hank.page.getByTestId('canvas-document-body')).toBeVisible({ timeout: 45_000 });

    const editor = body(hank.page);
    await expect(
      editor,
      `Grace's sentence never reached Hank's client, so there is nothing to anchor a comment to. ` +
        `This is a CRDT sync failure, not a comment failure.`,
    ).toContainText(ANCHOR_TEXT, { timeout: 45_000 });

    // Select the sentence. `createAnchor` refuses a range it cannot place, and
    // an empty selection leaves the Comment button disabled — so the selection
    // is made with the keyboard (deterministic) rather than by dragging.
    // Click the paragraph that HOLDS the sentence, addressed by its text.
    // Clicking the editor itself puts the caret wherever the centre of a
    // 1056px page happens to be — usually the empty space under the prose —
    // and Home/Shift+End then selects nothing at all.
    await editor.getByText(ANCHOR_TEXT).click();
    await hank.page.keyboard.press('Home');
    await hank.page.keyboard.press('Shift+End');

    const commentBtn = hank.page.getByTestId('canvas-comment-selection');
    await expect(
      commentBtn,
      `the Comment control is still disabled, which means the editor reports no selection. The ` +
        `composer cannot open without one — createAnchor has nothing to anchor to.`,
    ).toBeEnabled({ timeout: 15_000 });
    await commentBtn.click();

    await expect(hank.page.getByTestId('canvas-comment-composer')).toBeVisible({ timeout: 15_000 });
    // The quote is the composer's proof that it captured a RANGE and not just
    // a caret — a comment anchored to an empty range would be filed but never
    // findable in the document.
    await expect(hank.page.getByTestId('canvas-comment-quote')).toContainText(ANCHOR_TEXT);

    await hank.page.getByTestId('canvas-comment-input').fill(COMMENT_TEXT);
    await hank.page.getByTestId('canvas-comment-submit').click();

    // The gutter is the receipt: the comment came back from platform-api and
    // was placed. Without this, an outright rejected POST would present later
    // as "Bob's My Items is empty".
    await expect(
      hank.page.getByTestId('canvas-document-gutter'),
      `the comment never appeared in the margin of the document it was left on. The POST to ` +
        `platform-api was rejected, or the comment came back without an anchor the gutter could ` +
        `place.`,
    ).toContainText(COMMENT_TEXT, { timeout: 45_000 });

    await assertNoReload(hank, 'leaving the comment');
  });

  // ── 3. Bob, who was mentioned, is told ──────────────────────────────────
  //
  // The headline claim. Bob's browser opens only now, so the comment reaches
  // him through `useDocumentComments`' mount fetch — the path that has to work
  // for anybody who was not already looking at the page.
  test("Bob's My Items lists the mention", async ({ browser }) => {
    bob = await openAs(browser, 'bob', NONCE, { path: docPath });
    await expect(bob.page.getByTestId('canvas-document-body')).toBeVisible({ timeout: 45_000 });

    const panel = await openMyItems(bob);
    await expect(
      panel,
      `Bob was named in a comment on this page and My Items does not know. On a canvas the ` +
        `comment is filed under the UNSECTIONED sentinel because there are no sections — a ` +
        `mention scan driven by the SECTION list looks at nothing here and this panel is ` +
        `permanently empty, which is indistinguishable from having no mentions.`,
    ).toContainText(COMMENT_TEXT, { timeout: 45_000 });

    // The panel's own empty state, asserted as absent. `toContainText` above
    // would already fail without it, but this is the sentence a human reads
    // when the bug is live, and naming it makes the failure legible.
    await expect(panel).not.toContainText('No mentions or tasks for you');

    await assertNoReload(bob, 'opening My Items');
  });

  // ── 4. …and Hank, who wrote it, should not be ───────────────────────────
  //
  // ⚠️ MARKED `test.fail()`: this is BROKEN in the live app right now, and
  // writing this spec is what found it. Read before deleting the annotation.
  //
  // The comment names Hank too. `useMyMentionsAndTasks` has a guard for
  // exactly this — "Skip self-authored comments", `comment.userId === userId`
  // — and in the app that comparison can never be true:
  //
  //   • `comment.userId` is the AUTH SUBJECT. platform-api stamps it from the
  //     bearer, and it comes back as `dev-e2e-hank-<nonce>`.
  //   • the page's `userId` prop is the per-WEBSOCKET clientId. App.tsx wires
  //     the route as `userId={clientId ?? 'anonymous'}` — a fresh UUID minted
  //     by the gateway on every connection.
  //
  // So the two are never equal, the guard never fires, and My Items reports
  // your own remarks back to you. The same mistake was already found and fixed
  // one layer up — `ConversationsRoute` carries the comment "The AUTH SUBJECT,
  // not props.userId — that is the per-connection clientId … so comparing
  // peers against it never matched and every DM row was labelled with the
  // viewer's own name" — and the document route was not swept with it.
  //
  // The hook's own unit tests pass `userId` in directly, so they are green on
  // a guard that is inert everywhere it actually runs. That is the whole
  // reason this had to be an e2e assertion.
  //
  // When the route is fixed to pass the auth subject, this test starts
  // PASSING, Playwright reports it as an unexpected pass, and the annotation
  // below should be deleted — leaving a real regression test behind.
  test('Hank is not told about the mention he wrote himself', async () => {
    test.fail(
      true,
      'KNOWN BUG: DocumentEditorRoute passes the per-connection clientId as `userId`, so the ' +
        'self-authored guard in useMyMentionsAndTasks never fires. See the note above.',
    );
    const panel = await openMyItems(hank);
    await expect(
      panel,
      `Hank is being told he was mentioned by Hank. The scan must skip a comment whose userId is ` +
        `yours — see the "Skip self-authored comments" guard in useMyMentionsAndTasks.`,
    ).not.toContainText(COMMENT_TEXT, { timeout: 20_000 });
    await expect(panel).toContainText('No mentions or tasks for you');
  });

  // ── 5. …and Grace, who is neither, is not ───────────────────────────────
  //
  // The control. Without it, a panel that listed EVERY comment on the document
  // would satisfy test 3 completely.
  test('Grace, who is neither author nor mentioned, sees nothing', async () => {
    const panel = await openMyItems(grace);
    await expect(
      panel,
      `Grace is being shown a comment that names two other people. My Items is listing comments, ` +
        `not mentions — which makes it useless on any document with a discussion on it.`,
    ).not.toContainText(COMMENT_TEXT, { timeout: 20_000 });
    await expect(panel).toContainText('No mentions or tasks for you');
  });
});
