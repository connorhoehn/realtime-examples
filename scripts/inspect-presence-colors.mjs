#!/usr/bin/env node
// inspect-presence-colors.mjs — one-shot JSON dump of documents:presence
//
// Connects as observer-bot, fetches the initial presence snapshot, and
// prints each user with their hex color so the operator can confirm
// the realtime-modules color-derivation patch is active on the gateway.
//
// Use: node scripts/inspect-presence-colors.mjs [--gateway ws://localhost:18080]

import WebSocket from 'ws';

const GATEWAY = process.argv.includes('--gateway')
  ? process.argv[process.argv.indexOf('--gateway') + 1]
  : 'ws://localhost:18080';
const USER = 'color-inspector';
const TIMEOUT_MS = 4_000;

const url = `${GATEWAY}?userId=${encodeURIComponent(USER)}`;
const ws = new WebSocket(url);
let connectedSent = false;
const presenceByChannel = new Map();

const timeout = setTimeout(() => {
  console.error('[inspect] timeout waiting for presence snapshot');
  process.exit(1);
}, TIMEOUT_MS);

ws.on('open', () => {
  // Wait for session:connected before sending service messages.
});

ws.on('message', (raw) => {
  let msg;
  try { msg = JSON.parse(raw.toString()); } catch { return; }
  if (msg.type === 'session:connected' && !connectedSent) {
    connectedSent = true;
    ws.send(JSON.stringify({ service: 'crdt', action: 'getDocumentPresence' }));
    return;
  }
  // documents:presence push OR crdt:documentPresence response.
  const documents = msg.documents || msg.presence;
  if (!documents) return;
  // Normalize: documents could be array of {documentId, users} OR
  // object keyed by channel.
  if (Array.isArray(documents)) {
    for (const d of documents) presenceByChannel.set(d.documentId, d.users || []);
  } else {
    for (const [chanId, users] of Object.entries(documents)) {
      presenceByChannel.set(chanId, users || []);
    }
  }
  // Print + exit once we have any presence data.
  clearTimeout(timeout);
  const out = [];
  for (const [chanId, users] of presenceByChannel) {
    if (!users.length) continue;
    out.push(`\n${chanId}`);
    for (const u of users) {
      const color = u.color || '(no color)';
      const mode = u.mode ? `  mode=${u.mode}` : '';
      const idle = u.idle ? '  idle=true' : '';
      // Emit an ANSI-colored block matching the hex if possible.
      const r = parseInt(color.slice(1, 3), 16);
      const g = parseInt(color.slice(3, 5), 16);
      const b = parseInt(color.slice(5, 7), 16);
      const block = Number.isFinite(r)
        ? `\x1b[48;2;${r};${g};${b}m   \x1b[0m`
        : '   ';
      out.push(`  ${block} ${color}  ${u.userId.padEnd(20)} ${u.displayName ?? ''}${mode}${idle}`);
    }
  }
  if (out.length === 0) {
    console.log('No users currently present in any document channel.');
  } else {
    console.log('Per-user color from documents:presence broadcast:');
    console.log(out.join('\n'));
  }
  ws.close();
  process.exit(0);
});

ws.on('error', (e) => {
  console.error(`[inspect] error: ${e.message}`);
  process.exit(1);
});
