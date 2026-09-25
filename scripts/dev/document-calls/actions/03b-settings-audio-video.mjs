// Mockup 03b — Call settings, Audio & video tab, opened from the 02 scene.
import { click, inCallScene, need } from '../lib.mjs';

export default async (page) => {
  await inCallScene(page);
  await click(page, 'call-dock-settings', { surface: 'in-call dock' });
  await need(page, 'call-settings-drawer', { surface: 'call settings' });
  await need(page, 'call-settings-tab-audio-video', { surface: 'call settings' });
  await need(page, 'settings-preview', { surface: 'call settings (audio & video)' });
};
