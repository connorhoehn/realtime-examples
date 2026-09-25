// Mockup 04 — Call settings, Effects tab: Warm filter and Blur background
// picked (2 changes), not applied.
import { click, inCallScene, need, waitText } from '../lib.mjs';

export default async (page) => {
  await inCallScene(page);
  await click(page, 'call-dock-settings', { surface: 'in-call dock' });
  await click(page, 'call-settings-tab-effects', { surface: 'call settings' });
  await need(page, 'effects-preview', { surface: 'call settings (effects)' });
  await click(page, 'effects-filter-warm', { surface: 'call settings (effects)' });
  await click(page, 'effects-background-blur', { surface: 'call settings (effects)' });
  await waitText(await need(page, 'effects-changes', { surface: 'call settings (effects)' }), /2 changes/, 'effects-changes');
};
