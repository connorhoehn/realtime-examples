// Test helper for the library's message action bar (ui-components 2.45x+).
//
// Since the action bar moved into the message row header's actions slot
// (ui-components fc1f8c1a), a row's Reply / Pin / Forward controls live in a
// "Message actions" popover opened from a per-row toggle, not inline on the
// row. Mirrors the library's own `openMessageActions` test helper.
import { fireEvent, screen, within } from '@testing-library/react';

/**
 * Open the action popover of `row` (default: the last chat message on
 * screen). A no-op when the row has no toggle (an older inline action bar).
 */
export function openMessageActions(row?: HTMLElement): void {
  const target = row ?? screen.queryAllByTestId('chat-message').at(-1);
  const scope = target ? within(target) : screen;
  const trigger = scope.queryAllByRole('button', { name: 'Message actions' }).at(-1);
  if (!trigger || trigger.getAttribute('aria-expanded') === 'true') return;
  fireEvent.keyDown(document, { key: 'Escape' });
  fireEvent.click(trigger);
}
