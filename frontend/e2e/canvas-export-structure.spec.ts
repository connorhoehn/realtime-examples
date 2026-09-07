// frontend/e2e/canvas-export-structure.spec.ts
//
// Export a page-shaped document to markdown. Is the STRUCTURE still in the
// file, or did it come out as loose lines of prose?
//
// ## Why this spec exists
//
// The canvas markdown writer reads ProseMirror's node names off what yjs
// actually serialises, and `Y.XmlFragment.toString()` calls
// `nodeName.toLocaleLowerCase()`. So a `bulletList` node arrives as
// `<bulletlist>`. Matching the camelCase schema names therefore worked by
// ACCIDENT for `heading` and `paragraph` — which are already lowercase — and
// missed every list, task list, code block and rule. All of them fell through
// to `default`, which returns the node's text, and the export flattened a
// structured page into paragraphs.
//
// The failure is completely silent. You get a download, the file opens, the
// words are all there, and only the shape is gone.
//
// ## Why an e2e spec when `canvasFragmentToMarkdown` is already unit-tested
//
// `__tests__/canvasExportMarkdown.test.ts` feeds that function XML strings it
// writes by hand, so it pins the WRITER and nothing else. Four things between
// the toolbar and the download are invisible to it, and each has its own way
// to fail:
//
//   • whether the toolbar's buttons produce the node names the writer expects
//     — the entire bug above was a disagreement about node names;
//   • whether `isCanvas` is true, which is the gate that chooses this writer
//     at all. It used to be inferred as `sections.length === 0`, and a
//     CONVERTED document keeps its frozen legacy sections, so the inference
//     said "legacy" and Export wrote out pre-conversion content;
//   • whether the fragment handed over is the one the page is editing
//     (`getCanvasFragment`, keyed `CANVAS_BODY_KEY`) rather than an empty one;
//   • whether the bytes reach a file at all — `writeExport` revokes its object
//     URL on the line after the click.
//
// So this drives the real toolbar, in a real document, and reads the file the
// browser actually downloaded.
//
// ## What is asserted
//
// Three structures, chosen because all three were flattened by the same bug
// and each proves a different branch of the writer:
//
//   bullet list   `- item`          — the list branch
//   task list     `- [x]` / `- [ ]` — the list branch AND the checked attribute
//   code block    a ``` fence       — a leaf branch whose text must NOT be
//                                     collapsed (`textOf` squashes whitespace;
//                                     the code branch deliberately does not)
//
// The ticked/unticked pair matters on its own: an export that wrote `- [ ]`
// for everything would still look structured and would still be wrong.
//
// ## Environment
//
//   frontend      http://localhost:15174   (PLAYWRIGHT_BASE_URL)
//   gateway       ws://localhost:18080     — the Y.Doc rides the socket
//
// No calls, no media, no LVS. Plain `chromium` project.
//
// Run it alone, with retries off:
//   NODE_OPTIONS=--max-old-space-size=6144 \
//     npx playwright test e2e/canvas-export-structure.spec.ts \
//       --project=chromium --retries=0 --workers=1

import { readFileSync } from 'node:fs';
import { test, expect, type Download, type Locator, type Page } from '@playwright/test';
import { assertNoReload, closeAll, openAs, runNonce, type Person } from './helpers/twoPeople';

// A TALLER viewport than the config's 1920×900, for this file only, and the
// reason is a real layout defect rather than a preference.
//
// The ⋯ dropdown is `absolute right-0 top-full` inside a `div.relative` that
// sits beside the ⋯ button at y≈162. It does NOT render there. Measured, on an
// empty document: the ⋯ button's box is y=162, and the "Export Markdown" row
// is at y=1029 — 867px below the control it belongs to, i.e. `top-full` is
// resolving against something far taller than its wrapper, so that wrapper is
// not the offset parent it is meant to be.
//
// At 900px tall that puts every export row BELOW THE FOLD, and they cannot be
// scrolled to: DocumentHeader is `sticky top-[53px]`, so scrolling the page
// moves the menu by exactly as much as it moves the viewport. Playwright says
// so in as many words — 348 × "done scrolling … element is outside of the
// viewport" — and a person with a 900px-tall window has the same problem.
//
// This got worse mid-session: a Print row and a separator were added to this
// menu while this spec was being written, moving everything down another ~70px.
//
// Raising the viewport is the honest workaround for a spec whose subject is
// the CONTENT of the export, not the menu's geometry. The geometry defect is
// reported separately — it should be fixed in DocumentHeader, not here.
test.use({ viewport: { width: 1920, height: 1200 } });

const NONCE = runNonce();
const DOC_TITLE = `Export shape ${NONCE}`;

// Distinctive enough that finding them in the file proves they came from THIS
// run's typing, not from a template, a demo document or a stale download.
const BULLET_ONE = `bullet-alpha-${NONCE}`;
const BULLET_TWO = `bullet-beta-${NONCE}`;
const TASK_DONE = `task-done-${NONCE}`;
const TASK_OPEN = `task-open-${NONCE}`;
const CODE_LINE = `const answer_${NONCE} = 42;`;

/** The contenteditable ProseMirror surface inside the page. */
function body(page: Page): Locator {
  return page.getByTestId('canvas-document-body').locator('.ProseMirror').first();
}

/**
 * Press ⋯ → Export Markdown and hand back the file the browser downloaded.
 *
 * ## Why the retry, and why the failure it guards against lies
 *
 * The export menu's geometry is broken (see the `test.use` note at the top of
 * this file), and when the item lands outside the viewport the click never
 * settles at all. Written the obvious way —
 * `Promise.all([page.waitForEvent('download'), item.click()])` — the click
 * simply never settles, so the FIRST thing to time out is the download, and
 * the error reads "waiting for event download" as if the export had run and
 * produced nothing. It cost a wrong diagnosis (an object-URL race in
 * `writeExport`) before the retry below separated the two.
 *
 * The retry that remains is cheap insurance on the export itself, and it fails
 * loudly rather than quietly after four attempts.
 */
async function exportMarkdown(page: Page): Promise<Download> {
  let lastErr = '';
  for (let attempt = 1; attempt <= 4; attempt++) {
    // The ⋯ menu, addressed by its title. It carries no testid of its own —
    // see the report — and its label is a single glyph, so title is the most
    // stable handle available without touching app source.
    await page.getByTitle('More actions').click();
    const item = page.getByTestId('document-header-export-markdown');
    await expect(
      item,
      `the ⋯ menu did not open, or has no "Export Markdown" item in it.`,
    ).toBeVisible({ timeout: 15_000 });

    const pending = page
      .waitForEvent('download', { timeout: 20_000 })
      .catch((e: Error) => {
        lastErr = e.message;
        return null;
      });
    await item.click();
    const download = await pending;
    if (download) return download;
  }
  throw new Error(
    `Export Markdown was clicked four times and the browser never started a download. The ` +
      `menu item exists and the click was accepted, so this is not a selector problem: either ` +
      `exportJSON() returned null (the document never loaded) or writeExport's object URL is ` +
      `being revoked before the fetch begins, every time. Last wait failed with: ${lastErr}`,
  );
}

/**
 * A toolbar button, by the key `DocumentToolbar` builds its testid from.
 *
 * These are `onMouseDown` handlers that `preventDefault()` — deliberately, so
 * the editor keeps its selection while the button runs. A Playwright click
 * sends mousedown before mouseup, so it takes the same path a person's click
 * does; `page.evaluate`-ing the command instead would skip the very wiring
 * this spec is here to check.
 */
function toolbarBtn(page: Page, key: string): Locator {
  return page.getByTestId(`document-toolbar-${key}`);
}

test.describe.configure({ mode: 'serial' });

test.describe('exporting a page-shaped document to markdown', () => {
  // A document create over the CRDT service, a Tiptap editor to come up, and a
  // download to land.
  test.setTimeout(180_000);

  let author: Person;
  /** The downloaded .md, read once in the export test and asserted after. */
  let markdown = '';

  test.afterAll(async () => {
    await closeAll(author);
  });

  // ── 1. A page with real structure on it ─────────────────────────────────
  //
  // Its own test so "the toolbar never made a task list" is never reported as
  // "the export dropped it". The two failures live in different files.
  test('the author builds a page with a bullet list, a task list and a code block', async ({
    browser,
  }) => {
    author = await openAs(browser, 'grace', NONCE, { path: '/documents' });

    // "Page" explicitly, not the modal's default. The shape decides which of
    // the editor's two branches opens AND which export writer runs, so a spec
    // that let the default choose would silently stop testing the canvas the
    // day the default moved.
    await author.page.getByTestId('new-document-btn').click();
    await expect(author.page.getByTestId('doc-shape-page')).toBeVisible({ timeout: 20_000 });
    await author.page.getByTestId('doc-shape-page').click();
    await author.page.getByTestId('new-doc-title').fill(DOC_TITLE);
    await author.page.getByTestId('new-doc-submit').click();

    await expect(author.page).toHaveURL(/\/documents\/[^/]+$/, { timeout: 30_000 });
    await expect(author.page.getByTestId('document-editor-page')).toBeVisible({ timeout: 30_000 });

    // The canvas, specifically. `canvas-document-body` exists only on the
    // page-shaped branch — a section-shaped document renders section editors
    // instead — so this is also the assertion that the shape picker worked.
    await expect(
      author.page.getByTestId('canvas-document-body'),
      `this document did not open as a page. Either the "Page" shape did not stick at create ` +
        `time, or the editor decided it was section-shaped — in which case the export under ` +
        `test here is not the writer that would run.`,
    ).toBeVisible({ timeout: 45_000 });

    const editor = body(author.page);
    await expect(editor).toBeVisible({ timeout: 30_000 });
    // The first block, not the editor's centre. `.ProseMirror` fills a
    // 1056px-tall sheet of paper, so a centre click on an empty document lands
    // in whitespace well below the one paragraph there is; the caret still
    // ends up in the document, but only by accident of ProseMirror's
    // nearest-position handling.
    await editor.locator('p').first().click();

    // A plain paragraph first, so the structured blocks below are not the
    // document's first node. The writer walks the root's children in order and
    // an off-by-one there would be hidden by starting at index 0.
    await author.page.keyboard.type(`Notes for ${NONCE}`);
    await author.page.keyboard.press('Enter');

    // ── bullets ──
    await toolbarBtn(author.page, 'bulletList').click();
    await author.page.keyboard.type(BULLET_ONE);
    await author.page.keyboard.press('Enter');
    await author.page.keyboard.type(BULLET_TWO);
    // Enter on an empty list item lifts out of the list rather than adding a
    // third bullet — that is Tiptap's own behaviour and the reason there is no
    // "leave list" button to press.
    await author.page.keyboard.press('Enter');
    await author.page.keyboard.press('Enter');

    // ── tasks ──
    await toolbarBtn(author.page, 'taskList').click();
    await author.page.keyboard.type(TASK_DONE);
    await author.page.keyboard.press('Enter');
    await author.page.keyboard.type(TASK_OPEN);
    await author.page.keyboard.press('Enter');
    await author.page.keyboard.press('Enter');

    // ── code ──
    //
    // Through the block Select, which is how the toolbar offers it: there is
    // no code-block BUTTON. `setNode('codeBlock')` is what the option runs.
    await author.page.getByTestId('document-toolbar-block').selectOption('codeBlock');
    await author.page.keyboard.type(CODE_LINE);

    // Tick exactly ONE task, and the first one. Both boxes unticked would let
    // a writer that hardcoded `- [ ]` pass; both ticked would let one that
    // hardcoded `- [x]` pass.
    const taskItems = author.page.getByTestId('canvas-document-body').locator('li[data-checked]');
    await expect(
      taskItems,
      `the task list never materialised — the toolbar's ☑ button did nothing. TaskList/TaskItem ` +
        `come from ui-components' TiptapEditor, not from CANVAS_EXTENSIONS, so this is what a ` +
        `missing extension looks like from the outside.`,
    ).toHaveCount(2, { timeout: 20_000 });

    await taskItems.first().locator('input[type="checkbox"]').click();
    await expect(taskItems.first()).toHaveAttribute('data-checked', 'true', { timeout: 10_000 });
    await expect(
      taskItems.nth(1),
      `both task items ticked. The export cannot distinguish - [x] from - [ ] if the document ` +
        `does not, so the rest of this spec would be asserting nothing.`,
    ).toHaveAttribute('data-checked', 'false');

    await assertNoReload(author, 'typing the document');
  });

  // ── 2. The file ─────────────────────────────────────────────────────────
  test('Export Markdown downloads a file with the words in it', async () => {
    const download = await exportMarkdown(author.page);

    const file = await download.path();
    expect(
      file,
      `Export Markdown was clicked and accepted, but the browser produced no file. ` +
        `writeExport revokes its object URL on the line after a.click(), so a fetch that had ` +
        `not started yet gets nothing.`,
    ).toBeTruthy();
    markdown = readFileSync(file!, 'utf8');

    expect(download.suggestedFilename()).toBe(`${DOC_TITLE}.md`);
    // The body reached the file at all. This is the older, cruder break — an
    // export built from `data.sections` on a page-shaped document wrote a
    // title and nothing under it — and it has to be separated from the
    // flattening below, because an empty file passes no structural assertion
    // for a reason that has nothing to do with structure.
    expect(
      markdown,
      `the exported file does not contain the document's text. Content that is on the page but ` +
        `not in the file means the canvas branch read the wrong fragment (or `+
        `\`isCanvas\` was false and the section writer ran on an empty section list). File was:\n${markdown}`,
    ).toContain(BULLET_ONE);
  });

  // ── 3. The structure ────────────────────────────────────────────────────
  //
  // Split from the download above on purpose: "the file is empty" and "the
  // file is flat" are different bugs in different functions, and collapsing
  // them into one test makes the report say the wrong thing half the time.
  test('the bullet list is still a list', async () => {
    expect(
      markdown,
      `bullets came out as loose lines. This is the node-name casing bug: yjs lowercases ` +
        `nodeName, so <bulletList> serialises as <bulletlist> and misses a camelCase match, ` +
        `falling through to the text-only default. File was:\n${markdown}`,
    ).toContain(`- ${BULLET_ONE}`);
    expect(markdown).toContain(`- ${BULLET_TWO}`);
  });

  test('the task list keeps which box was ticked', async () => {
    expect(
      markdown,
      `the ticked task lost its tick. The marker comes from the taskItem's \`checked\` ` +
        `attribute; \`- [ ] ${TASK_DONE}\` here means the attribute was not read, and no marker ` +
        `at all means the whole taskList branch was missed. File was:\n${markdown}`,
    ).toContain(`- [x] ${TASK_DONE}`);
    expect(
      markdown,
      `the untouched task came out ticked — every task would read as done. File was:\n${markdown}`,
    ).toContain(`- [ ] ${TASK_OPEN}`);
  });

  test('the code block is still fenced', async () => {
    expect(
      markdown,
      `the code block is not fenced. Unfenced code in a markdown file is prose: it reflows, and ` +
        `anything in it that looks like markdown gets rendered as markdown. File was:\n${markdown}`,
    ).toMatch(new RegExp('```\\n' + CODE_LINE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\n```'));
  });
});
