// frontend/scripts/active-now-live-check.mjs
//
// Acceptance check for the Active Now split view against the seeded scenario.
// Headless, read-only, and it never sends a message: it loads the panel, reads
// what the reader would read, opens a card's pane, and captures the result.
//
//   node scripts/active-now-live-check.mjs [output directory]
//
// Requires the dev server on :15174 and `node scripts/seed-active-now-scenario.mjs`
// to have been run from the repository root.

import { chromium } from '@playwright/test';

const OUT = process.argv[2] ?? '/tmp';
const DAY = process.env.ACTIVE_NOW_DAY ?? new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
const SCOPE = `as=frank&panel=work-graph%3Adev-connor&panel.day=${DAY}&panel.timezone=America%2FNew_York`;
const URL = `http://localhost:15174/social/chat/dm/dev-connor?${SCOPE}`;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1506, height: 900 } });
const problems = [];
page.on('console', async (m) => {
  if (m.type() !== 'error') return;
  // jsonValue() serialises an Error, an ErrorEvent and a PromiseRejectionEvent
  // all to `{}`, which is how this used to report a bare "error: " with nothing
  // after it. Reach through to the thing that actually failed instead.
  const args = await Promise.all(m.args().map((a) => a.evaluate((v) => {
    if (v instanceof Error) return `${v.name}: ${v.message}`;
    if (typeof ErrorEvent !== 'undefined' && v instanceof ErrorEvent) {
      return v.error?.message ?? v.message ?? 'ErrorEvent';
    }
    if (typeof PromiseRejectionEvent !== 'undefined' && v instanceof PromiseRejectionEvent) {
      return v.reason?.message ?? String(v.reason ?? 'unhandled rejection');
    }
    if (v && typeof v === 'object') {
      if (typeof v.message === 'string' && v.message) return v.message;
      try { return JSON.stringify(v); } catch { return Object.prototype.toString.call(v); }
    }
    return String(v);
  }).catch(() => '?')));
  const text = args.map((a) => String(a)).filter((a) => a && a !== '{}').join(' | ').trim();
  problems.push(`${m.type()}: ${(text || m.text() || '(no message)').slice(0, 400)}`);
});
page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
// Name the resource behind a "Failed to load resource" console error, so a 404 can be attributed.
page.on('requestfailed', (r) => {
  const why = r.failure()?.errorText ?? '';
  if (why === 'net::ERR_ABORTED') return; // the page navigated on; not a defect
  problems.push(`requestfailed: ${r.method()} ${r.url().slice(0, 160)} — ${why}`);
});
page.on('response', (r) => { if (r.status() >= 400) problems.push(`http ${r.status()}: ${r.request().method()} ${r.url().slice(0, 160)}`); });

async function settle(ms = 1400) { await page.waitForTimeout(ms); }

await page.goto(URL, { waitUntil: 'domcontentloaded' });
// The gateway socket keeps the network busy forever, so wait on the thing
// under test rather than on idleness.
await page.locator('[data-testid="work-activity-header"]').first().waitFor({ timeout: 20000 }).catch(() => {});
await page.locator('.react-flow__node-activity').first().waitFor({ timeout: 20000 }).catch(() => {});
await settle();
// The shell's workspace sidebar is not part of this feature and is collapsed
// in the approved prototypes.
await page.getByRole('button', { name: /collapse|hide workspace|«/i }).first().click({ timeout: 2000 }).catch(() => {});
await settle();

console.log('HEADER', JSON.stringify(await page.locator('[data-testid="work-activity-header"]').first().innerText().catch(() => '(none)')));
console.log('EFFORT ORDER', JSON.stringify(
  await page.locator('.react-flow__node-effort').evaluateAll((els) => els.map((el) => {
    const r = el.getBoundingClientRect();
    return { title: (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 24), x: Math.round(r.x) };
  }).sort((a, b) => a.x - b.x).map((e) => e.title)),
));
console.log('previews on canvas', await page.locator('[data-testid="work-artifact-preview"] img, [data-testid="work-artifact-preview"]').count());

// Context sources fold behind a chip; unfold them so every card is on screen.
for (const chip of await page.getByRole('button', { name: /sources/i }).all()) {
  await chip.click({ timeout: 2000 }).catch(() => {});
}
await settle(900);

const cards = await page.locator('.react-flow__node-activity').evaluateAll((els) => els.map((el) => ({
  id: (el.getAttribute('data-id') ?? '').split('","').pop()?.replace(/"\]$/, '') ?? '',
  text: (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 120),
})));
for (const card of cards) console.log('CARD', JSON.stringify(card.text));

console.log('DM MESSAGES', JSON.stringify(
  await page.locator('[data-testid="chat-message"], [data-testid^="chat-message"]').allInnerTexts()
    .then((all) => all.map((t) => t.replace(/\s+/g, ' ').trim().slice(0, 90)))
    .catch(() => []),
));

await page.screenshot({ path: `${OUT}/live-split.png` });

// Open each card in turn and capture the pane it produces.
for (const [name, title] of [
  ['artifact', 'Sprint review'],
  ['meeting', 'Planning sync'],
  ['agent', 'Generate presentation'],
  ['terminal', 'Cloud terminal'],
]) {
  // By the card's OWN title, not by substring: "Generate presentation" also
  // mentions "Sprint review" in its body.
  const index = await page.locator('.react-flow__node-activity').evaluateAll(
    (els, wanted) => els.findIndex((el) => {
      const heading = (el.querySelector('[class*="font-semibold"], h3, h4')?.textContent ?? el.textContent ?? '').trim();
      return heading.replace(/\s+/g, ' ').startsWith(wanted);
    }),
    title,
  );
  if (index < 0) { console.log(`no ${name} card`); continue; }
  // The canvas re-fits on its own when the container resizes (pane open/close),
  // but a graph wider than the floor zoom can allow still leaves some cards
  // outside the clipped viewport. Bring everything back into frame before
  // each click rather than clicking blind at a card's last-known position.
  await page.getByRole('button', { name: 'Fit graph' }).click({ timeout: 3000 }).catch(() => {});
  await settle(500);
  const card = page.locator('.react-flow__node-activity').nth(index);
  await card.click({ timeout: 5000 }).catch((e) => console.log(`${name} click failed`, e.message.slice(0, 120)));
  await settle(900);
  const pane = page.locator('[data-testid="work-node-pane"]');
  console.log(`PANE ${name}`, (await pane.count()) ? JSON.stringify((await pane.innerText()).replace(/\s+/g, ' ').slice(0, 300)) : '(none)');
  console.log(`  preview in pane`, await pane.locator('img').count());
  console.log(`  actions`, JSON.stringify(await pane.getByRole('button').allInnerTexts().catch(() => [])));
  await page.screenshot({ path: `${OUT}/live-pane-${name}.png` });
}

// The deliberate full view: rail stays, peer chat hides.
await page.getByRole('button', { name: 'Expand board' }).first().click({ timeout: 4000 }).catch(() => {});
await settle();
console.log('FULL rail present', await page.locator('[data-testid="dm-rail"]').count(), 'url', page.url().includes('workGraphFull=1'));
await page.screenshot({ path: `${OUT}/live-full.png` });

console.log('PROBLEMS', JSON.stringify(problems.slice(0, 10)));
await browser.close();
