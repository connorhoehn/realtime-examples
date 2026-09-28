// mockup-compare --actions: put the page (connor, in the DM with alice) on a
// live DM call so the shelf is docked above the composer, then return.
// A canvas + oscillator stands in for the camera: mockup-compare's chromium
// has no fake-device flags.
const fake = (label) => {
  const make = () => {
    const c = document.createElement('canvas'); c.width = 640; c.height = 360;
    const g = c.getContext('2d');
    const hue = [...label].reduce((a, ch) => a + ch.charCodeAt(0), 0) % 360;
    const draw = () => { g.fillStyle = `hsl(${hue} 55% 42%)`; g.fillRect(0, 0, 640, 360); g.fillStyle = '#fff'; g.font = 'bold 48px sans-serif'; g.fillText(label, 40, 200); requestAnimationFrame(draw); };
    draw();
    const s = c.captureStream(15);
    try { const ac = new AudioContext(); const o = ac.createOscillator(); const gn = ac.createGain(); gn.gain.value = 0.02; const d = ac.createMediaStreamDestination(); o.connect(gn); gn.connect(d); o.start(); s.addTrack(d.stream.getAudioTracks()[0]); } catch { /* no audio */ }
    return s;
  };
  const md = navigator.mediaDevices;
  if (!md) return;
  md.getUserMedia = async (cons) => { const s = make(); if (cons && cons.audio === false) s.getAudioTracks().forEach((t) => s.removeTrack(t)); if (cons && cons.video === false) s.getVideoTracks().forEach((t) => s.removeTrack(t)); return s; };
  md.enumerateDevices = async () => [{ deviceId: 'fake-cam', kind: 'videoinput', label: 'Fake camera', groupId: 'g' }, { deviceId: 'fake-mic', kind: 'audioinput', label: 'Fake mic', groupId: 'g' }];
};

export default async (page) => {
  const base = new URL(page.url()).origin;
  const theme = await page.evaluate(() => localStorage.getItem('wsg-theme') ?? 'light');
  await page.context().grantPermissions(['camera', 'microphone'], { origin: base });
  await page.context().addInitScript(fake, 'CONNOR');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.getByTestId('chat-panel-composer-slot').waitFor({ timeout: 20000 });
  const browser = page.context().browser();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, permissions: ['camera', 'microphone'] });
  await ctx.addInitScript(([t]) => { try { localStorage.setItem('wsg-theme', t); } catch {} }, [theme]);
  await ctx.addInitScript(fake, 'ALICE');
  const callee = await ctx.newPage();
  await callee.goto(`${base}/social/chat/dm/dev-connor?as=alice`, { waitUntil: 'domcontentloaded' });
  await callee.getByTestId('chat-panel-composer-slot').waitFor({ timeout: 20000 });
  await page.waitForTimeout(1500);
  await page.getByTestId('dm-thread-video-call').click();
  await callee.locator('[data-testid="incoming-call-toast"]').first().getByRole('button', { name: /(accept|join|answer)/i }).first().click({ timeout: 15000 });
  await page.locator('[data-testid="hangout-overlay"][data-chrome="shelf"]').waitFor({ state: 'attached', timeout: 15000 });
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="call-dock-tiles"] video').length >= 2, null, { timeout: 15000 }).catch(() => {});
  await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
  await page.waitForTimeout(3000);
};
