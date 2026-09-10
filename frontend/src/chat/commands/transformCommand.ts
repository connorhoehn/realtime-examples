// frontend/src/chat/commands/transformCommand.ts
//
// `/transform <type>` — the open document rewritten under another type, as a
// NEW page. Same shape as the editor's "Transform to <type>" menu: the typed
// page is created EMPTY (no type kick-start — the run is about to write it),
// the `transform` command dispatches with the new page as `documentId` and
// the open one as `extra.sourceDocumentId`, and the new page opens beside the
// chat so the person watches Haiku build it. The original is never touched.

import type { ChatCommand } from '@connorhoehn/ui-components/social';
import { type AppChatCommandDeps, createDocumentAndWait, openDocumentId, resolveTypeArgument, searchTypes } from './deps';
import { dispatchServerCommand } from './dispatch';

export function transformCommand(deps: AppChatCommandDeps): ChatCommand {
  return {
    trigger: '/transform',
    label: 'Transform the open document into another type',
    hint: 'pick the target type',
    description: 'Creates a new page of the chosen type and has Haiku rewrite the open document into it as a collaborator. The original is unchanged; the new page opens beside the chat.',
    scope: 'document-open',
    disabledHint: 'Open a document beside the chat first — /transform rewrites the document you are looking at',
    argument: {
      placeholder: 'pick the target type',
      search: (query) => searchTypes(deps.loadTypes(), query, false),
      onPick: () => 'execute',
    },
    async run(ctx) {
      const sourceDocumentId = openDocumentId(ctx);
      if (!sourceDocumentId) throw new Error('Open a document beside the chat first — /transform rewrites the document you are looking at.');
      const { type } = resolveTypeArgument(deps, ctx);
      if (!type) throw new Error(ctx.argumentText.trim() ? `No document type called "${ctx.argumentText.trim()}"` : 'Pick the type to transform into: /transform <type>');
      const source = deps.docsDomain?.documents.find((d) => d.id === sourceDocumentId);
      const created = await createDocumentAndWait(deps, {
        title: `${source?.title?.trim() || 'Untitled'} — ${type.name}`,
        type: type.name,
        icon: type.icon,
        documentTypeId: type.id,
        shape: 'page',
        bodyless: true,
        channel: ctx.channel || undefined,
      });
      const outcome = await dispatchServerCommand(deps.apiBaseUrl, ctx, '/transform', {
        text: `/transform ${type.name}`,
        argumentText: type.name,
        documentId: created.id,
        documentTitle: created.title,
        argument: { id: type.id, label: type.name },
        extra: { sourceDocumentId },
      }, `/transform ${type.name}`);
      ctx.sidePanel.open({ kind: 'document', id: created.id, title: created.title });
      return outcome;
    },
  };
}

export default transformCommand;
