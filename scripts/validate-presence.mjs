#!/usr/bin/env node
/**
 * validate-presence.mjs
 *
 * Connects to the gateway as an observer, requests the document list and an
 * initial presence snapshot, then listens for live documents:presence push
 * frames for --watch-seconds and prints a human-readable table.
 *
 * Wire shapes (verified from DocumentPresenceService.js + CRDTService.js):
 *
 *   Inbound  → { service: 'crdt', action: 'listDocuments' }
 *   Response ← { type: 'crdt', action: 'documentList',
 *                documents: [{ id, title, type, status, ... }] }
 *
 *   Inbound  → { service: 'crdt', action: 'getDocumentPresence' }
 *   Response ← { type: 'crdt', action: 'documentPresence',
 *                presence: { 'doc:<id>': [{userId,displayName,color,idle}] } }
 *
 *   Push     ← { type: 'documents:presence',
 *                documents: [{ documentId: 'doc:<id>',
 *                              users: [{userId,displayName,color,idle}] }],
 *                timestamp: ISO8601 }
 *
 * Usage:
 *   node scripts/validate-presence.mjs \
 *     [--gateway ws://localhost:18080] \
 *     [--watch-seconds 60] \
 *     [--user observer-bot]
 *
 * Exit 0 if at least one document had at least one user present at some point.
 * Exit 1 otherwise.
 */

import { createRequire } from 'module';
import { parseArgs } from 'util';

const require = createRequire(import.meta.url);
const WebSocket = require('ws');

// ---------------------------------------------------------------------------
// Arg parsing
// ---------------------------------------------------------------------------
const { values: args } = parseArgs({
  options: {
    gateway:       { type: 'string',  default: 'ws://localhost:18080' },
    'watch-seconds': { type: 'string', default: '60' },
    user:          { type: 'string',  default: 'observer-bot' },
  },
  strict: false,
});

const GATEWAY_URL    = args.gateway;
const WATCH_SECONDS  = Math.max(1, parseInt(args['watch-seconds'], 10) || 60);
const OBSERVER_USER  = args.user;

// ---------------------------------------------------------------------------
// ANSI helpers (works fine when piped — Node handles TTY detection elsewhere)
// ---------------------------------------------------------------------------
const RESET  = '\x1b[0m';
const BOLD   = '\x1b[1m';
const DIM    = '\x1b[2m';
const GREEN  = '\x1b[32m';
const YELLOW = '\x1b[33m';
const CYAN   = '\x1b[36m';
const RED    = '\x1b[31m';

function ansi(code, text) { return `${code}${text}${RESET}`; }

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
/** Map<docId(bare uuid), { id, title, type }> */
const docMeta = new Map();

/**
 * Map<channelId('doc:<uuid>'), { users: Set<userId>, lastUpdate: ISO|null }>
 * Built from both the snapshot response and live push frames.
 */
const presenceState = new Map();

let docListReceived     = false;
let snapshotReceived    = false;
let presenceFrameCount  = 0;
let anyUserEverPresent  = false;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Return { id, title } for a channel like 'doc:<uuid>' */
function metaForChannel(channelId) {
  const docId = channelId.startsWith('doc:') ? channelId.slice(4) : channelId;
  return docMeta.get(docId) || { id: docId, title: '(unknown)' };
}

function ensureChannel(channelId) {
  if (!presenceState.has(channelId)) {
    presenceState.set(channelId, { users: new Set(), lastUpdate: null });
  }
  return presenceState.get(channelId);
}

/**
 * Apply a documents:presence broadcast push frame.
 * Shape: { type: 'documents:presence', documents: [{ documentId, users }], timestamp }
 */
function applyPresencePush(msg) {
  const ts = msg.timestamp || new Date().toISOString();
  for (const entry of (msg.documents || [])) {
    const channelId = entry.documentId;            // e.g. 'doc:<uuid>'
    const users = Array.isArray(entry.users) ? entry.users : [];
    const ch = ensureChannel(channelId);
    ch.users.clear();
    for (const u of users) {
      ch.users.add(u.userId || u.displayName || '?');
      anyUserEverPresent = true;
    }
    ch.lastUpdate = ts;
  }
}

/**
 * Apply a getDocumentPresence snapshot response.
 * Shape: { type: 'crdt', action: 'documentPresence',
 *          presence: { 'doc:<id>': [{userId,displayName,color,idle}] } }
 */
function applyPresenceSnapshot(presence) {
  for (const [channelId, users] of Object.entries(presence || {})) {
    const ch = ensureChannel(channelId);
    ch.users.clear();
    for (const u of (users || [])) {
      ch.users.add(u.userId || u.displayName || '?');
      anyUserEverPresent = true;
    }
    ch.lastUpdate = new Date().toISOString();
  }
}

// ---------------------------------------------------------------------------
// Table rendering
// ---------------------------------------------------------------------------

const COL_ID    = 36;
const COL_TITLE = 28;
const COL_USERS = 32;
const COL_UPD   = 24;

function pad(str, len) {
  const s = String(str);
  return s.length >= len ? s.slice(0, len - 1) + '…' : s.padEnd(len);
}

function renderTable() {
  const header =
    ansi(BOLD + CYAN, pad('documentId (channel)', COL_ID)) + ' ' +
    ansi(BOLD + CYAN, pad('title',                COL_TITLE)) + ' ' +
    ansi(BOLD + CYAN, pad('users-present',        COL_USERS)) + ' ' +
    ansi(BOLD + CYAN, pad('last-update',          COL_UPD));

  const sep = ansi(DIM, '-'.repeat(COL_ID + COL_TITLE + COL_USERS + COL_UPD + 3));

  const rows = [];

  // Channels we have presence state for
  const trackedChannels = new Set(presenceState.keys());

  // Also add 'doc:<id>' for every doc we got from listDocuments
  for (const [id] of docMeta) {
    trackedChannels.add(`doc:${id}`);
  }

  for (const channelId of [...trackedChannels].sort()) {
    const meta = metaForChannel(channelId);
    const ch   = presenceState.get(channelId);
    const users = ch ? [...ch.users] : [];
    const lastUpdate = ch?.lastUpdate
      ? ch.lastUpdate.replace('T', ' ').replace(/\.\d+Z$/, ' UTC')
      : ansi(DIM, '—');

    const usersStr = users.length === 0
      ? ansi(DIM, '(empty)')
      : users.map(u => ansi(GREEN, u)).join(', ');

    rows.push(
      pad(channelId, COL_ID) + ' ' +
      pad(meta.title, COL_TITLE) + ' ' +
      pad(users.length === 0 ? '(empty)' : users.join(', '), COL_USERS) + ' ' +
      pad(ch?.lastUpdate ? ch.lastUpdate.replace('T', ' ').replace(/\.\d+Z$/, ' UTC') : '—', COL_UPD)
    );
  }

  if (rows.length === 0) {
    rows.push(ansi(DIM, '  (no documents found)'));
  }

  return [sep, header, sep, ...rows, sep].join('\n');
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function log(msg)  { process.stdout.write(msg + '\n'); }
function warn(msg) { process.stderr.write(ansi(YELLOW, '[WARN] ') + msg + '\n'); }
function err(msg)  { process.stderr.write(ansi(RED,    '[ERR]  ') + msg + '\n'); }
function info(msg) { process.stdout.write(ansi(CYAN,   '[INFO] ') + msg + '\n'); }

const wsUrl = `${GATEWAY_URL}?userId=${encodeURIComponent(OBSERVER_USER)}`;

info(`Connecting to ${wsUrl}`);
info(`Watch window: ${WATCH_SECONDS}s`);

const ws = new WebSocket(wsUrl, {
  // SKIP_AUTH mode: no token needed; userId query param is enough
  handshakeTimeout: 10_000,
});

let watchTimer = null;

ws.on('open', () => {
  info('Connected. Requesting document list + presence snapshot…');
  ws.send(JSON.stringify({ service: 'crdt', action: 'listDocuments' }));
  ws.send(JSON.stringify({ service: 'crdt', action: 'getDocumentPresence' }));
});

ws.on('message', (raw) => {
  let msg;
  try {
    msg = JSON.parse(raw.toString());
  } catch {
    warn(`Non-JSON frame: ${raw.toString().slice(0, 120)}`);
    return;
  }

  // ---- documentList response ----
  if (msg.type === 'crdt' && msg.action === 'documentList') {
    docListReceived = true;
    const docs = Array.isArray(msg.documents) ? msg.documents : [];
    for (const d of docs) {
      docMeta.set(d.id, { id: d.id, title: d.title || d.id, type: d.type });
    }
    info(`Received documentList: ${docs.length} document(s)`);
    maybeStartWatching();
    return;
  }

  // ---- documentPresence snapshot response ----
  if (msg.type === 'crdt' && msg.action === 'documentPresence') {
    snapshotReceived = true;
    applyPresenceSnapshot(msg.presence);
    const total = Object.values(msg.presence || {})
      .reduce((n, arr) => n + (Array.isArray(arr) ? arr.length : 0), 0);
    info(`Received documentPresence snapshot: ${total} user(s) across ${Object.keys(msg.presence || {}).length} channel(s)`);
    maybeStartWatching();
    return;
  }

  // ---- live documents:presence push ----
  if (msg.type === 'documents:presence') {
    presenceFrameCount++;
    applyPresencePush(msg);
    const totalUsers = (msg.documents || []).reduce((n, d) => n + (d.users || []).length, 0);
    info(`[frame #${presenceFrameCount}] documents:presence — ${(msg.documents || []).length} channel(s), ${totalUsers} user(s) | ts=${msg.timestamp}`);
    printCurrentTable();
    return;
  }

  // ---- errors ----
  if (msg.type === 'error') {
    warn(`Gateway error: ${JSON.stringify(msg)}`);
    return;
  }

  // Other frames (crdt:snapshot, chat, presence, etc.) — silently ignore
});

ws.on('error', (e) => {
  err(`WebSocket error: ${e.message}`);
  finish(false);
});

ws.on('close', (code, reason) => {
  if (watchTimer) return; // normal close after watch window; finish() already called
  warn(`Connection closed unexpectedly (code=${code} reason=${reason})`);
  finish(false);
});

function maybeStartWatching() {
  if (!docListReceived || !snapshotReceived) return;
  if (watchTimer) return;

  log('');
  log(ansi(BOLD, `=== Initial presence snapshot ===`));
  printCurrentTable();
  log('');
  info(`Watching for live documents:presence frames for ${WATCH_SECONDS}s…`);
  log(ansi(DIM, '(subscribing to a doc channel will trigger a broadcast; you can also run the seeder now)'));
  log('');

  watchTimer = setTimeout(() => {
    finish(anyUserEverPresent);
  }, WATCH_SECONDS * 1000);
}

function printCurrentTable() {
  log('');
  log(renderTable());
  log('');
}

function finish(success) {
  if (watchTimer) {
    clearTimeout(watchTimer);
    watchTimer = null;
  }
  try { ws.close(); } catch { /* ignore */ }

  log('');
  log(ansi(BOLD, `=== Final presence state ===`));
  printCurrentTable();

  log(ansi(BOLD, `=== Summary ===`));
  log(`  documents tracked : ${docMeta.size}`);
  log(`  presence channels : ${presenceState.size}`);
  log(`  live push frames  : ${presenceFrameCount}`);
  log(`  any user seen     : ${anyUserEverPresent ? ansi(GREEN, 'YES') : ansi(RED, 'NO')}`);
  log('');

  if (success) {
    log(ansi(GREEN + BOLD, '[PASS] At least one document had at least one user present.'));
    process.exit(0);
  } else {
    log(ansi(RED + BOLD,
      '[FAIL] No users were observed in any document during the watch window.'
    ));
    log(ansi(DIM, '       To populate presence, subscribe to a doc: channel from another client,'));
    log(ansi(DIM, '       or run the Playwright seeder first, then re-run this script.'));
    process.exit(1);
  }
}

// Handle Ctrl-C gracefully
process.on('SIGINT', () => {
  log('\nInterrupted.');
  finish(anyUserEverPresent);
});
