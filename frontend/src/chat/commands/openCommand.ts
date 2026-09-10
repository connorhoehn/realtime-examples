// frontend/src/chat/commands/openCommand.ts
//
// `/open <document>` — a document beside the conversation, picked from the
// argument menu (top 8 by title, most recent first). Picking a row IS the
// command: the composer clears and the panel opens.

import type { ChatCommand } from '@connorhoehn/ui-components/social';
import { type AppChatCommandDeps, documentArgumentItem, resolveDocumentArgument, searchDocuments } from './deps';

export function openCommand(deps: AppChatCommandDeps): ChatCommand {
  return {
    trigger: '/open',
    label: 'Open a document beside the chat',
    hint: 'type a document name',
    description: 'Opens the document in a panel beside this conversation — the same live editor, with the thread kept where it is.',
    argument: {
      placeholder: 'type a document name',
      search: (query) => searchDocuments(deps.docsDomain?.documents ?? [], query).map(documentArgumentItem),
      onPick: () => 'execute',
    },
    async run(ctx) {
      const doc = resolveDocumentArgument(deps, ctx, 'open');
      return { kind: 'panel', panel: { kind: 'document', id: doc.id, title: doc.title } };
    },
  };
}

export default openCommand;
