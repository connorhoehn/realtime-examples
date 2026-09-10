// frontend/src/chat/commands/summarizeCommand.ts
//
// `/summarize` — this conversation written up as a page. The page is created
// EMPTY, then the `summarize` command runs with it as `documentId`; the card's
// result opens the page once the run has written it.
//
// PRIVATE BY DEFAULT. The card goes to the person who asked, not the thread:
// the outcome says `visibility: 'private'` and MessagesPage shows it to them
// alone with "Post to conversation". Until they post, the page is NOT bound to
// the channel either — a half-written summary must not appear in the
// channel's Documents tab — so `channel` is left off here and stamped on the
// page when the card is posted.

import type { ChatCommand } from '@connorhoehn/ui-components/social';
import { type AppChatCommandDeps, createDocumentAndWait } from './deps';
import { dispatchServerCommand } from './dispatch';

export function summarizeCommand(deps: AppChatCommandDeps): ChatCommand {
  return {
    trigger: '/summarize',
    label: 'Summarise this conversation into a page',
    hint: 'Haiku reads the thread and writes a page here',
    description: 'Creates a page and has Haiku write a summary of the thread into it as a collaborator. Only you see the card until you post it into the conversation.',
    scope: () => !!deps.docsDomain,
    disabledHint: 'Documents are not available here',
    async run(ctx) {
      const name = deps.conversationName?.() || ctx.channel || 'this conversation';
      const created = await createDocumentAndWait(deps, {
        title: `Summary of ${name}`,
        type: 'custom',
        shape: 'page',
        bodyless: true,
      });
      const outcome = await dispatchServerCommand(deps.apiBaseUrl, ctx, '/summarize', {
        text: ctx.text,
        documentId: created.id,
        documentTitle: created.title,
      }, ctx.text.trim() || '/summarize');
      // Private by default: the card is the requester's until they post it.
      return { ...outcome, visibility: 'private' };
    },
  };
}

export default summarizeCommand;
