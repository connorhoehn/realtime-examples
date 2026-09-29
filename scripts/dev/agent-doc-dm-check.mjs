// scripts/dev/agent-doc-dm-check.mjs — docs/design/agent-loops/verify/VERIFY.md.
// dave (Agent mode) sends `/agent Blank page title it pizza oven` in the dave ↔ eve DM
// while eve watches; records both gateway sockets (CDP) until the run card turns into
// the document card, and screenshots both sides.
// Usage: OUT=<dir>/ node scripts/dev/agent-doc-dm-check.mjs   (TXT=… to change the prompt)
import { createRequire } from 'node:module';
import fs from 'node:fs';
const { chromium } = createRequire(new URL('../../frontend/package.json', import.meta.url).pathname)('playwright');
const OUT = process.env.OUT ?? new URL('../../docs/design/agent-loops/verify/', import.meta.url).pathname;
const TXT = process.env.TXT ?? '/agent Blank page title it pizza oven';
const b = await chromium.launch();
const log = [];
const t0 = Date.now();
async function user(as, url) {
  const ctx = await b.newContext({ viewport: { width: 1280, height: 800 } });
  const p = await ctx.newPage();
  p.on('pageerror', e => console.log(as, 'PAGEERR', e.message));
  const cdp = await ctx.newCDPSession(p);
  await cdp.send('Network.enable');
  const socks = new Map();
  cdp.on('Network.webSocketCreated', e => socks.set(e.requestId, e.url));
  const rec = dir => e => {
    if (!(socks.get(e.requestId) ?? '').includes(':18080')) return;
    let f; try { f = JSON.parse(e.response.payloadData); } catch { return; }
    if (f.service === 'presence' || f.type === 'pong' || f.type === 'ping' || f.action === 'ping') return;
    const ch = f.channel ?? f.data?.channel ?? f.payload?.channel;
    if (ch && !String(ch).includes('dave') && !String(ch).includes('eve')) return;
    log.push({ t: ((Date.now() - t0) / 1000).toFixed(1), as, dir, f });
  };
  cdp.on('Network.webSocketFrameSent', rec('sent'));
  cdp.on('Network.webSocketFrameReceived', rec('recv'));
  await p.goto(url);
  return p;
}
const dave = await user('dave', 'http://localhost:15174/social/chat/dm/dev-eve?as=dave');
const eve = await user('eve', 'http://localhost:15174/social/chat/dm/dev-dave?as=eve');
await dave.waitForSelector('[data-testid="rich-chat-surface-input"]', { timeout: 30000 });
await eve.waitForSelector('[data-testid="rich-chat-surface-input"]', { timeout: 30000 });
await dave.waitForTimeout(2500);
await dave.click('[data-testid="rich-chat-surface-input"]');
await dave.click('[data-testid="rich-chat-surface-mode-menu"]');
await dave.getByRole('menuitem', { name: /^Agent/ }).or(dave.getByRole('menuitemradio', { name: /^Agent/ })).first().click();
await dave.waitForTimeout(500);
console.log('mode', await dave.getAttribute('[data-testid="rich-chat-surface"]', 'data-mode'));
await dave.click('[data-testid="rich-chat-surface-input"]');
await dave.keyboard.type(TXT);
await dave.waitForTimeout(400);
await dave.screenshot({ path: OUT + '01-dave-typed.png' });
const mark = log.length;
await dave.keyboard.press('Enter');
let shot = 2, done = false;
for (let i = 0; i < 60 && !done; i++) {
  await dave.waitForTimeout(3000);
  const msgs = log.slice(mark).filter(x => x.as === 'dave' && x.dir === 'recv' && (x.f.service ?? x.f.type) === 'chat');
  const anyDoc = msgs.some(x => JSON.stringify(x.f).includes('"kind":"document"'));
  if (i === 1 || i === 4) await dave.screenshot({ path: OUT + `0${shot++}-dave-t${i}.png` });
  if (anyDoc) { await dave.waitForTimeout(4000); done = true; }
}
await dave.screenshot({ path: OUT + '05-dave-final.png' });
await eve.screenshot({ path: OUT + '06-eve-final.png' });
fs.writeFileSync(OUT + 'frames.json', JSON.stringify(log.slice(mark), null, 1));
console.log('done?', done, 'frames', log.length - mark);
for (const x of log.slice(mark)) if (x.f.service === 'chat' || x.f.type === 'chat') console.log(x.t, x.as, x.dir, x.f.action ?? x.f.type, JSON.stringify(x.f).slice(0, 260));
await b.close();
