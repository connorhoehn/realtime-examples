// frontend/src/chat/commands/docCommand.ts
//
// `/doc <instruction>` — edit the document open beside the conversation, as a
// pipeline run that lands in the thread as the run's card.

import type { ChatCommand } from '@connorhoehn/ui-components/social';
import { type AppChatCommandDeps, documentTitleFor, openDocumentId } from './deps';
import { dispatchServerCommand } from './dispatch';

export function docCommand(deps: Pick<AppChatCommandDeps, 'apiBaseUrl'> & Partial<Pick<AppChatCommandDeps, 'docsDomain'>>): ChatCommand {
  return {
    trigger: '/doc',
    label: 'Edit the open document with Haiku',
    hint: 'Runs as a pipeline; the edit lands as a collaborator',
    description: 'What happens: the pipeline reads the open document, Haiku decides the smallest block edits that satisfy your instruction, and the change is applied as a collaborator — you will see Haiku appear in the document and this message turn into the run’s status.',
    scope: 'document-open',
    disabledHint: 'Open a document beside the chat first — /doc edits the document you are looking at',
    async run(ctx) {
      const documentId = openDocumentId(ctx);
      if (!documentId) throw new Error('Open a document beside the chat first — /doc edits the document you are looking at.');
      const instruction = ctx.argumentText.trim();
      if (!instruction) throw new Error('Say what to change: /doc <instruction>');
      // The card names the document; the server only knows its id.
      const documentTitle = documentTitleFor(deps.docsDomain?.documents, documentId, ctx);
      return dispatchServerCommand(deps.apiBaseUrl, ctx, '/doc', { text: instruction, argumentText: instruction, documentId, documentTitle }, `/doc ${instruction}`);
    },
  };
}

export default docCommand;
