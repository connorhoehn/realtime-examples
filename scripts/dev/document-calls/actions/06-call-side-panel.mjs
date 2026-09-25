// Mockup 06 — Call side panel. From the 02 scene, Alice presents Auth
// architecture (from her own panel, which she then closes); connor opens
// People from the dock.
import { click, closePanel, inCallScene, need, openPeoplePanel, waitText } from '../lib.mjs';

export default async (page) => {
  const { alice } = await inCallScene(page);
  await openPeoplePanel(alice);
  await click(alice, 'call-present', { surface: 'call side panel (alice)' });
  await waitText(await need(alice, 'call-present', { surface: 'call side panel (alice)' }), /Stop presenting/, 'call-present for the presenter');
  await closePanel(alice);
  await openPeoplePanel(page);
  await need(page, 'call-people-list', { surface: 'call side panel' });
  await need(page, 'call-documents-list', { surface: 'call side panel' });
};
