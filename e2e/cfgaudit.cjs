const { chromium } = require('@playwright/test');
const TARGETS = [
  ['cbad0173-7ce5-4548-96ac-dd56971998c2', 'Photo Auto-tag'],
  ['document-agent-edit', 'Document agent edit'],
];
(async () => {
  const b = await chromium.launch({ channel: 'chromium', headless: true });
  const p = await (await b.newContext({ viewport: { width: 1600, height: 1000 } })).newPage();
  for (const [id, name] of TARGETS) {
    await p.goto(`http://localhost:15174/pipelines/${id}?as=eve`, { waitUntil: 'domcontentloaded' });
    await p.waitForTimeout(6000);
    const ids = await p.evaluate(() => [...document.querySelectorAll('.react-flow__node')].map(n => n.getAttribute('data-id')));
    console.log(`\n===== ${name} (${ids.length} nodes) =====`);
    for (const nid of ids) {
      await p.click(`.react-flow__node[data-id="${nid}"]`, { force: true }).catch(()=>{});
      await p.waitForTimeout(700);
      const txt = await p.locator('[data-testid="config-panel"]').innerText().catch(() => '(no panel)');
      const type = await p.evaluate((n) => {
        const el = document.querySelector(`.react-flow__node[data-id="${n}"]`);
        return el ? [...el.classList].find(c=>c.startsWith('react-flow__node-')) : '?';
      }, nid);
      console.log(`\n--- node ${nid} [${type}] ---`);
      console.log(txt.replace(/\n{2,}/g, '\n').slice(0, 900));
    }
  }
  await b.close();
})();
