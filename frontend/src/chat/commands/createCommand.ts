// frontend/src/chat/commands/createCommand.ts
//
// `/create <type> <title>` — a new page, bound to this conversation, opened
// beside it. The type comes from the argument menu (or the first words of the
// text); whatever follows is the title. A picked type is INSERTED into the
// draft rather than executed, so the person can keep typing the title.

import type { ChatCommand } from '@connorhoehn/ui-components/social';
import { type AppChatCommandDeps, resolveTypeArgument, searchTypes } from './deps';

export function createCommand(deps: AppChatCommandDeps): ChatCommand {
  return {
    trigger: '/create',
    label: 'Create a page here',
    hint: 'pick a type, then type the title',
    description: 'Creates a new page bound to this conversation and opens it beside the chat. Pick a document type (or Blank page), then the rest of what you type becomes its title.',
    argument: {
      placeholder: 'pick a type, then type the title',
      search: (query) => searchTypes(deps.loadTypes(), query, true),
    },
    async run(ctx) {
      const domain = deps.docsDomain;
      if (!domain) throw new Error('Documents are not available here');
      const { type, rest } = resolveTypeArgument(deps, ctx);
      const title = rest.trim() || 'Untitled';
      const panel = ctx.sidePanel;
      domain.createDocument({
        title,
        type: type?.name ?? 'custom',
        ...(type?.icon ? { icon: type.icon } : {}),
        ...(type ? { documentTypeId: type.id } : {}),
        shape: 'page',
        channel: ctx.channel || undefined,
        // The command opens the page beside the chat itself; the domain must not navigate away.
        open: false,
        onCreated: (doc) => panel.open({ kind: 'document', id: doc.id, title: doc.title }),
      });
      ctx.toast?.(`Creating “${title}”${type ? ` as ${type.name}` : ''}…`, { type: 'info' });
      return { kind: 'none' };
    },
  };
}

export default createCommand;
