#!/usr/bin/env node
/**
 * run-presence-demo.mjs
 *
 * Opens N isolated Playwright browser contexts (headless Chromium), each
 * pre-populated with a dev identity and minimal localStorage, then navigates
 * every context into the same document so the /documents card shows N avatars.
 *
 * Usage:
 *   node scripts/run-presence-demo.mjs \
 *     --users alice,bob,carol \
 *     --doc demo-doc \
 *     [--hold-seconds 300]
 *
 * Options:
 *   --users   Comma-separated dev user names (alice|bob|carol|dave|eve|frank|grace|hank)
 *   --doc     Document ID to navigate into (e.g. demo-doc)
 *   --hold-seconds  How long to keep tabs open after all users are in (default 300)
 *
 * The script resolves Playwright from the sibling e2e/ directory so no extra
 * install step is needed — the e2e suite already pins @playwright/test.
 *
 * Presence is registered on the gateway when each tab's WS subscribes to
 * the `doc:<id>` channel, which happens automatically on DocumentEditorPage
 * mount. That triggers DocumentPresenceService.addClient() on the server.
 *
 * Smoke-test evidence: the script logs each user's WS connection state
 * observed in the browser console and checks for the `data-testid="document-editor-page"`
 * element before declaring a user "present".
 */

import { createRequire } from 'module';
import path from 'path';
import { fileURLToPath } from 'url';

// ── Resolve playwright from e2e/node_modules ─────────────────────────────────

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const e2eDir = path.join(__dirname, '..', 'e2e');

// Use createRequire so we can resolve from e2e's node_modules even though
// this script lives in scripts/ (which has no node_modules).
const requireFromE2e = createRequire(path.join(e2eDir, 'package.json'));
let chromium;
try {
  ({ chromium } = requireFromE2e('playwright'));
} catch (err) {
  process.stderr.write(
    `[presence-demo] ERROR: Could not load playwright from ${e2eDir}/node_modules.\n` +
    `  Run: cd ${e2eDir} && npx playwright install chromium\n` +
    `  ${err.message}\n`
  );
  process.exit(1);
}

// ── CLI args ──────────────────────────────────────────────────────────────────

const args = process.argv.slice(2);

function argVal(flag) {
  const idx = args.indexOf(flag);
  return idx !== -1 ? args[idx + 1] : undefined;
}

function die(msg) {
  process.stderr.write(`[presence-demo] ERROR: ${msg}\n`);
  process.exit(1);
}

const rawUsers = argVal('--users');
if (!rawUsers) die('--users is required (e.g. --users alice,bob,carol)');

const docId = argVal('--doc');
if (!docId) die('--doc is required (e.g. --doc demo-doc)');

const holdSeconds = parseInt(argVal('--hold-seconds') ?? '300', 10);
const BASE_URL = process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:15174';

const users = rawUsers.split(',').map((u) => u.trim()).filter(Boolean);
if (users.length === 0) die('--users produced an empty list');

// ── Logging ───────────────────────────────────────────────────────────────────

function log(msg) {
  process.stderr.write(`[presence-demo] ${msg}\n`);
}

// ── Minimal localStorage fixtures ─────────────────────────────────────────────
//
// ws_document_types_v1: the document editor page itself does NOT require this
// to render — it only touches useDocumentTypes when NewDocumentModal opens.
// However, pre-populating it avoids any code path that might conditionally
// redirect away from the editor if types are empty.
//
// Shape matches DocumentType in frontend/src/types/documentType.ts:
//   { id, name, description, icon, fields[], createdAt, updatedAt }
//
// One minimal "Note" type is enough — the editor doesn't validate it against
// the document's actual docType.

const MINIMAL_DOC_TYPES = JSON.stringify([
  {
    id: 'doctype-note',
    name: 'Note',
    description: 'Simple freeform note.',
    icon: '📄',
    fields: [
      {
        id: 'body',
        name: 'Body',
        sectionType: 'tiptap',
        required: false,
        defaultCollapsed: false,
        placeholder: '',
        hiddenInModes: [],
        rendererOverrides: {},
      },
    ],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  },
]);

// ── Per-user context setup ────────────────────────────────────────────────────

/**
 * Opens one isolated Chromium context for the given dev user, injects
 * the identity and localStorage fixtures, navigates into the document,
 * and waits for the editor to mount.
 *
 * Returns { context, page, name } so the caller can close them later.
 */
async function openUserInDoc(browser, name) {
  log(`  [${name}] creating context …`);

  const context = await browser.newContext({
    // Isolated storage per user — no shared cookies / localStorage
    storageState: undefined,
  });

  // Inject localStorage BEFORE the first page load so the React app
  // picks it up on hydration. addInitScript on the context applies to
  // every page in this context (current + future).
  await context.addInitScript(
    ({ docTypesKey, docTypesValue }) => {
      try {
        localStorage.setItem(docTypesKey, docTypesValue);
      } catch {
        // Rare quota error — ignore; presence still works without it.
      }
    },
    { docTypesKey: 'ws_document_types_v1', docTypesValue: MINIMAL_DOC_TYPES }
  );

  const page = await context.newPage();

  // Step 1: land on / with ?as=<name> so the SKIP_AUTH gate wires up the
  // dev identity (DEV_NAMES check in useAuth.ts).
  const identityUrl = `${BASE_URL}/?as=${encodeURIComponent(name)}`;
  log(`  [${name}] navigating to identity bootstrap URL: ${identityUrl}`);
  await page.goto(identityUrl);

  // Wait for the React app to mount past the auth gate. The app chrome
  // renders a <nav> once authenticated; in dev-bypass mode this is near-instant.
  await page
    .waitForSelector('nav, [role="navigation"], #root *', {
      state: 'visible',
      timeout: 15_000,
    })
    .catch(() => {
      log(`  [${name}] WARN: nav not found after 15s — continuing anyway`);
    });

  // Step 2: navigate to the document editor.
  const docUrl = `${BASE_URL}/documents/${encodeURIComponent(docId)}?as=${encodeURIComponent(name)}`;
  log(`  [${name}] navigating to doc: ${docUrl}`);
  await page.goto(docUrl);

  // Wait for the document editor page to mount. The page renders a
  // data-testid="document-editor-page" wrapper once the CRDT service
  // has connected and the editor is live. Allow 20s for cold WS startup.
  try {
    await page.waitForSelector('[data-testid="document-editor-page"]', {
      state: 'visible',
      timeout: 20_000,
    });
    log(`  [${name}] document editor mounted — user is NOW PRESENT in doc:${docId}`);
  } catch {
    // The editor might still be connecting — fall back to a softer check.
    const url = page.url();
    log(`  [${name}] WARN: editor testid not found within 20s (current url: ${url}); ` +
        `tab is open but editor may still be loading`);
  }

  // Capture any WS-related console messages to stderr for smoke-test evidence.
  page.on('console', (msg) => {
    const text = msg.text();
    if (/ws|websocket|presence|crdt|connected|subscribe/i.test(text)) {
      log(`  [${name}][console] ${text.slice(0, 200)}`);
    }
  });

  return { context, page, name };
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  log(`Starting presence demo`);
  log(`  users       : ${users.join(', ')}`);
  log(`  doc         : ${docId}`);
  log(`  hold-seconds: ${holdSeconds}`);
  log(`  base URL    : ${BASE_URL}`);

  const browser = await chromium.launch({
    headless: true,
    args: [
      // Avoid GPU/sandbox issues in CI / local headless mode
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
    ],
  });

  const handles = [];

  // Open all users in parallel for speed — each gets its own isolated context.
  log(`\nOpening ${users.length} browser context(s) …`);
  const results = await Promise.allSettled(
    users.map((name) => openUserInDoc(browser, name))
  );

  for (const result of results) {
    if (result.status === 'fulfilled') {
      handles.push(result.value);
    } else {
      log(`ERROR: one user context failed to open: ${result.reason}`);
    }
  }

  const successCount = handles.length;
  if (successCount === 0) {
    log('No users successfully opened — exiting.');
    await browser.close();
    process.exit(1);
  }

  process.stderr.write(
    `\n[presence-demo] ${successCount} user(s) present in doc:${docId} — holding for ${holdSeconds}s\n` +
    `  Users: ${handles.map((h) => h.name).join(', ')}\n` +
    `  Press Ctrl+C to terminate early.\n\n`
  );

  // ── Hold ─────────────────────────────────────────────────────────────────────

  let terminated = false;

  async function cleanup() {
    if (terminated) return;
    terminated = true;
    log('Closing all browser contexts …');
    await Promise.allSettled(handles.map((h) => h.context.close().catch(() => {})));
    await browser.close().catch(() => {});
    log('Done.');
  }

  // Graceful SIGINT (Ctrl+C)
  process.once('SIGINT', async () => {
    log('\nSIGINT received — shutting down …');
    await cleanup();
    process.exit(0);
  });

  process.once('SIGTERM', async () => {
    log('\nSIGTERM received — shutting down …');
    await cleanup();
    process.exit(0);
  });

  // Sleep for holdSeconds, then close.
  await new Promise((resolve) => setTimeout(resolve, holdSeconds * 1_000));

  await cleanup();
  process.exit(0);
}

main().catch((err) => {
  process.stderr.write(`[presence-demo] FATAL: ${err.stack ?? err.message}\n`);
  process.exit(1);
});
