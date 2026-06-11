// frontend/test-utils/rfConnect.js
//
// Reliable React-Flow (xyflow v12) edge-connect for Playwright automation.
//
// Why this is needed — two failure modes that bit us repeatedly:
//   1. Synthetic events don't work. Dispatching PointerEvent via
//      element.dispatchEvent() never engages xyflow's connection logic
//      (its handler binds through React's delegated listeners and bails;
//      we confirmed setPointerCapture is never even called). Only a REAL
//      pointer (Playwright page.mouse, CDP-backed) drives a connection.
//   2. Handle occlusion. The node's body content/text often paints over
//      the *center* of an edge handle, so a real-mouse click at the
//      handle center lands on the node body (and drags the node) instead
//      of starting a connection. We must target a pixel where
//      elementFromPoint() actually returns the handle.
//
// The fix is the COMBINATION: find a non-occluded handle pixel in-page,
// then drive a real page.mouse drag (hover → down → stepped moves →
// up at the target's clear pixel). xyflow finds the target via its
// connectionRadius, so the drop only needs to land near the handle.
//
// Usage (Playwright):
//   await rfConnect(page,
//     '.react-flow__node-trigger .react-flow__handle.source',
//     '.react-flow__node-image\\:upscale .react-flow__handle.target');
//
// Returns { ok, edgesBefore, edgesAfter }. ok === edgesAfter > edgesBefore.

/**
 * Find a viewport pixel where elementFromPoint() returns the handle
 * itself (i.e. not occluded by node body content). Scans the handle's
 * width (plus a few px outside the node) along its vertical center.
 * Returns {x,y} or null if the handle is fully occluded.
 */
async function clearHandlePixel(page, selector) {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const cy = Math.round(r.y + r.height / 2);
    // Prefer the outer edge first (least likely to be under node body).
    for (let x = Math.round(r.right) + 3; x >= Math.round(r.left) - 3; x--) {
      if (document.elementFromPoint(x, cy) === el) return { x, y: cy };
    }
    return null; // fully occluded
  }, selector);
}

/**
 * Connect two React-Flow handles with a real-mouse drag.
 * @param {import('@playwright/test').Page} page
 * @param {string} sourceSelector  CSS selector for the SOURCE handle (.react-flow__handle.source)
 * @param {string} targetSelector  CSS selector for the TARGET handle (.react-flow__handle.target)
 * @param {object} [opts] { steps=20, settleMs=200 }
 */
async function rfConnect(page, sourceSelector, targetSelector, opts = {}) {
  const steps = opts.steps ?? 20;
  const settleMs = opts.settleMs ?? 200;

  const edgesBefore = await page.locator('.react-flow__edge').count();

  const s = await clearHandlePixel(page, sourceSelector);
  const d = await clearHandlePixel(page, targetSelector);
  if (!s) throw new Error(`rfConnect: source handle fully occluded or missing: ${sourceSelector}`);
  if (!d) throw new Error(`rfConnect: target handle fully occluded or missing: ${targetSelector}`);

  await page.mouse.move(s.x, s.y);          // hover arms the handle
  await page.waitForTimeout(settleMs);
  await page.mouse.down();
  await page.waitForTimeout(120);
  for (let i = 1; i <= steps; i++) {
    await page.mouse.move(s.x + (d.x - s.x) * (i / steps), s.y + (d.y - s.y) * (i / steps));
    await page.waitForTimeout(15);          // let xyflow track the connection line
  }
  await page.mouse.move(d.x, d.y);
  await page.waitForTimeout(settleMs);
  await page.mouse.up();
  await page.waitForTimeout(700);

  const edgesAfter = await page.locator('.react-flow__edge').count();
  return { ok: edgesAfter > edgesBefore, edgesBefore, edgesAfter };
}

module.exports = { rfConnect, clearHandlePixel };
