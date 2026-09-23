// frontend/src/chat/commands/editorCommands.ts
//
// The document editor's command layer: what a person can type with a `/`
// while a document is open — in the conversation panel beside it and in the
// page's docked composer alike. One list, so the two composers never
// disagree about what a slash does here.
//
// It is the same `/doc` the Messages page registers, with one word changed:
// in the editor the "open document" is the page itself, so the out-of-scope
// hint names the real reason. Nothing else is listed on purpose — `/open`,
// `/create`, `/agent` and the rest are the chat page's; a row that the
// editor's send path could not route would be a promise, not a hint.

import type { ChatCommand } from '@connorhoehn/ui-components/social';
import { docCommand } from './docCommand';

export function editorDocumentCommands(apiBaseUrl: string): ChatCommand[] {
  return [
    {
      ...docCommand({ apiBaseUrl }),
      label: 'Edit this document with Haiku',
      disabledHint: 'This conversation is not attached to a document',
    },
  ];
}

export default editorDocumentCommands;
