// frontend/src/chat/commands/shareCommand.ts
//
// `/share <document>` — the same card the "Share a document" button posts,
// reached from the keyboard. The page's own share path composes and sends it
// (composeDocumentShare + the conversation's send), so the two producers
// cannot drift.

import type { ChatCommand } from '@connorhoehn/ui-components/social';
import { type AppChatCommandDeps, documentArgumentItem, resolveDocumentArgument, searchDocuments } from './deps';

export function shareCommand(deps: AppChatCommandDeps): ChatCommand {
  return {
    trigger: '/share',
    label: 'Share a document here',
    hint: 'type a document name',
    description: 'Posts a document card into this conversation, the same as the Share a document button.',
    scope: () => typeof deps.shareDocument === 'function',
    disabledHint: 'Sharing is not available here',
    argument: {
      placeholder: 'type a document name',
      search: (query) => searchDocuments(deps.docsDomain?.documents ?? [], query).map(documentArgumentItem),
      onPick: () => 'execute',
    },
    async run(ctx) {
      if (!deps.shareDocument) throw new Error('Sharing is not available here');
      const doc = resolveDocumentArgument(deps, ctx, 'share');
      deps.shareDocument(doc.id);
      return { kind: 'none' };
    },
  };
}

export default shareCommand;
