#!/usr/bin/env node
// scripts/seed-chat.mjs — populate the chat surface with believable traffic.
//
// An empty chat page cannot be evaluated. "Does this look like Teams?" is a
// question about message density, name repetition, timestamp grouping, mention
// chips and attachment rows — none of which exist in a screenshot of an empty
// pane. So this seeds real conversations through the REAL path.
//
// It sends over WebSocket rather than writing DynamoDB directly, deliberately:
//   - the gateway writes the conversations index on send, which is what
//     GET /api/chat/conversations (and so the DM list) reads. A direct DDB
//     write would populate history and leave the sidebar empty.
//   - it exercises MentionNotifyingChatStore, so seeded mentions produce real
//     notifications instead of silent metadata.
//
// Identities match the frontend's dev-auth convention (`dev-<firstname>`, see
// useAuth.mintDevIdentitySub) so seeded threads belong to the user you are
// actually logged in as.
//
//   node scripts/seed-chat.mjs                 # seeds for dev-bob
//   SEED_FOR=dev-carol node scripts/seed-chat.mjs
//   SEED_FOR=dev-frank node scripts/seed-chat.mjs

import WebSocket from 'ws';

const API_URL = process.env.API_URL || 'http://localhost:13001';

const WS_URL = process.env.WS_URL || 'ws://localhost:18080';
const ME = process.env.SEED_FOR || 'dev-bob';

const PEOPLE = [
  { sub: 'dev-alice', first: 'Alice', last: 'Chen' },
  { sub: 'dev-bob',   first: 'Bob',   last: 'Martinez' },
  { sub: 'dev-carol', first: 'Carol', last: 'Johnson' },
  { sub: 'dev-dave',  first: 'Dave',  last: 'Williams' },
  { sub: 'dev-frank', first: 'Frank', last: 'Davis' },
  { sub: 'dev-grace', first: 'Grace', last: 'Wilson' },
  { sub: 'dev-hank',  first: 'Hank',  last: 'Anderson' },
  { sub: 'dev-nora',  first: 'Nora',  last: 'DaSilva' },
  { sub: 'dev-eve',   first: 'Eve',   last: 'Thompson' },
];
const by = (s) => PEOPLE.find((p) => p.sub === s);

function mintToken({ sub, first, last }) {
  const payload = Buffer.from(JSON.stringify({
    sub,
    email: `${first.toLowerCase()}.${last.toLowerCase()}@local.dev`,
    given_name: first, family_name: last, org_id: 'dev-org', exp: 9999999999,
  })).toString('base64').replace(/=/g, '');
  return `eyJhbGciOiJub25lIn0.${payload}.dev`;
}

/** DM channel id. Must match the app's dmChatChannelFor exactly — sorted ids
 *  joined by ':' behind the 'chat:dm:' prefix. Get this wrong and the seed
 *  lands in channels the UI never looks at. */
const dmChannel = (a, b) => `chat:dm:${[a, b].sort().join(':')}`;

function connect(person) {
  return new Promise((resolve, reject) => {
    // `?userId=`, not `?token=`. In SKIP_AUTH mode the gateway only reads a
    // token from the `bearer-token-v1` subprotocol; a query-string token is
    // ignored and identity falls back to a RANDOM `dev-user-xxxxxx`. Seeding
    // with a token therefore wrote every message under a throwaway id, so the
    // threads existed but belonged to nobody the app could see.
    const ws = new WebSocket(`${WS_URL}?userId=${encodeURIComponent(person.sub)}`,
      ['bearer-token-v1', mintToken(person)]);
    const t = setTimeout(() => reject(new Error(`connect timeout: ${person.sub}`)), 10000);
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg.type === 'session' && msg.status === 'connected') {
        clearTimeout(t); resolve(ws);
      }
      if (msg.type === 'error') console.error('  gateway error:', msg);
    });
    ws.on('error', (e) => { clearTimeout(t); reject(e); });
  });
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function send(ws, channel, message, metadata = {}) {
  ws.send(JSON.stringify({ service: 'chat', action: 'join', channel }));
  await wait(120);
  ws.send(JSON.stringify({ service: 'chat', action: 'send', channel, message, metadata }));
  await wait(160);
}

async function ensureProfile(person) {
  const headers = { Authorization: `Bearer ${mintToken(person)}`, 'Content-Type': 'application/json' };
  const existing = await fetch(`${API_URL}/api/profiles/${person.sub}`, { headers });
  if (existing.ok) return;
  if (existing.status !== 404) throw new Error(`profile lookup failed: ${existing.status}`);
  const res = await fetch(`${API_URL}/api/profiles`, {
    method: 'POST', headers,
    body: JSON.stringify({ displayName: `${person.first} ${person.last}`, bio: 'Local demo profile' }),
  });
  if (!res.ok && res.status !== 409) throw new Error(`profile seed failed: ${res.status}`);
}

// A thread reads as real when it has back-and-forth, varied length, and the
// occasional mention or file — not five identical lines from one person.
const THREADS = [
  { with: 'dev-carol', lines: [
    ['dev-carol', 'morning — did the canvas branch land?'],
    ['dev-bob',   'yep, merged last night. still want a second pair of eyes on the gutter anchors'],
    ['dev-carol', 'i can look after standup'],
    ['dev-bob',   'appreciated', { mentions: [{ id: 'dev-carol', label: 'Carol Johnson' }] }],
  ]},
  { with: 'dev-hank', lines: [
    ['dev-hank', 'the upload path is live on my branch'],
    ['dev-hank', 'the attachment descriptor now includes the file name, media type, and download URL'],
    ['dev-bob',  'nice — does it survive a reload?'],
    ['dev-hank', 'it does, metadata rides the message so history replays it'],
  ]},
  { with: 'dev-nora', lines: [
    ['dev-nora', 'pinging you on the mention notifications'],
    ['dev-bob',  'they land now — redis inbox + live frame'],
    ['dev-nora', 'perfect, that unblocks the inbox work'],
  ]},
  { with: 'dev-eve', lines: [
    ['dev-eve', 'can you review the recordings compose gap when you get a sec?'],
  ]},
];

const CHANNEL_TRAFFIC = [
  ['dev-carol', 'deploying the gateway change now'],
  ['dev-hank',  'watching the logs'],
  ['dev-nora',  'mention notifications verified end to end 🎉'],
  ['dev-bob',   'nice work all'],
];

/**
 * Mutual follows, because `POST /api/rooms/dm` refuses with
 *   403 "DM rooms can only be created between mutual friends"
 * otherwise. Without this the seeded threads exist in chat history but the app
 * cannot open a DM with anyone — clicking a name appears to do nothing, which
 * is exactly how this surfaced.
 */
async function befriend(a, b) {
  for (const [from, to] of [[a, b], [b, a]]) {
    const res = await fetch(`${API_URL}/api/social/follow/${to.sub}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${mintToken(from)}`, 'Content-Type': 'application/json' },
    });
    // 409 = already following. That is success for a seed script.
    if (!res.ok && res.status !== 409) {
      throw new Error(`follow ${from.sub} -> ${to.sub} failed: ${res.status}`);
    }
  }
}

(async () => {
  const me = by(ME);
  if (!me) throw new Error(`Unknown SEED_FOR ${ME}; use one of ${PEOPLE.map(p => p.sub).join(', ')}`);
  const threads = THREADS.filter(t => t.with !== ME);
  const participants = PEOPLE.filter(p => p.sub === ME || threads.some(t => t.with === p.sub)
    || CHANNEL_TRAFFIC.some(([who]) => (who === 'dev-bob' ? ME : who) === p.sub));
  for (const p of participants) {
    await ensureProfile(p);
    if (p.sub !== ME) await befriend(me, p);
  }
  console.log(`  ${participants.length - 1} mutual friendships for ${ME}`);

  const sockets = new Map();
  for (const p of participants) sockets.set(p.sub, await connect(p));
  console.log(`  connected ${sockets.size} identities`);

  for (const t of threads) {
    const channel = dmChannel(ME, t.with);
    for (const [who, text, meta] of t.lines) {
      const sender = who === 'dev-bob' ? ME : who;
      const p = by(sender);
      await send(sockets.get(sender), channel, text, {
        demo: true, displayName: `${p.first} ${p.last}`, ...(meta || {}),
      });
    }
    console.log(`  seeded DM with ${by(t.with).first}: ${t.lines.length} messages`);
  }

  for (const [who, text] of CHANNEL_TRAFFIC) {
    const sender = who === 'dev-bob' ? ME : who;
    const p = by(sender);
    const ws = sockets.get(sender);
    await send(ws, 'general', text, { demo: true, displayName: `${p.first} ${p.last}` });
    // The Activity shelf hydrates from the gateway's activity service, not
    // chat-messages. Publish only public-channel demo events, never DM text.
    ws.send(JSON.stringify({ service: 'activity', action: 'publish', event: {
      eventType: 'chat.message', detail: { channel: 'general', text, demo: true },
    } }));
    await wait(160);
  }
  console.log(`  seeded #general: ${CHANNEL_TRAFFIC.length} messages`);

  await wait(700);
  for (const ws of sockets.values()) ws.close();
  console.log('  done');
  process.exit(0);
})().catch((e) => { console.error('  seed failed:', e.message); process.exit(1); });
