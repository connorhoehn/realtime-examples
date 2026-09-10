// frontend/src/chat/commands/summarizeCommand.ts
//
// `/summarize` — this conversation written up as a page. The page is created
// EMPTY and bound to the channel, then the `summarize` command runs with it
// as `documentId`; the card's result opens the page once the run has written
// it.

import type { ChatCommand } from '@connorhoehn/ui-components/social';
import { type AppChatCommandDeps, createDocumentAndWait } from './deps';
import { dispatchServerCommand } from './dispatch';

export function summarizeCommand(deps: AppChatCommandDeps): ChatCommand {
  return {
    trigger: '/summarize',
    label: 'Summarise this conversation into a page',
    hint: 'Haiku reads the thread and writes a page here',
    description: 'Creates a page bound to this conversation and has Haiku write a summary of the thread into it as a collaborator. The card in the thread opens the page when it is done.',
    scope: () => !!deps.docsDomain,
    disabledHint: 'Documents are not available here',
    async run(ctx) {
      const name = deps.conversationName?.() || ctx.channel || 'this conversation';
      const created = await createDocumentAndWait(deps, {
        title: `Summary of ${name}`,
        type: 'custom',
        shape: 'page',
        bodyless: true,
        channel: ctx.channel || undefined,
      });
      return dispatchServerCommand(deps.apiBaseUrl, ctx, '/summarize', {
        text: ctx.text,
        documentId: created.id,
      }, ctx.text.trim() || '/summarize');
    },
  };
}

export default summarizeCommand;
