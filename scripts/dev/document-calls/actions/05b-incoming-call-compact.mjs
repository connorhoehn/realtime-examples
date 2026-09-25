// Mockup 05b — the compact incoming popover. Same scene as 05; the compact
// form is chosen by the app below 1440 px viewport width (run at 1280 × 720).
import { incomingScene } from './05-incoming-call.mjs';
import { need } from '../lib.mjs';

export default async (page) => {
  await incomingScene(page);
  const vp = page.viewportSize();
  if (vp && vp.width < 1440) {
    // No compact test id in §7; the full form's "invited you to a review" line must be gone.
    const pop = await need(page, 'incoming-call-popover', { surface: 'incoming popover' });
    if (await pop.getByText('invited you to a review').count()) {
      throw new Error('incoming-call-popover is not compact at < 1440 px ("invited you to a review" still shown)');
    }
  }
};
