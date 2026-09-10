// frontend/src/chat/commands/diagramCommand.ts
//
// `/diagram <title> — <prompt>` (or `/diagram <prompt>`) — a diagram board
// drawn by the `diagram-generate` pipeline. The board is created first
// (shape `diagram`, bound to this conversation), the command dispatches with
// it as `documentId` and the title in `extra.title`, and the board opens
// beside the chat so the person watches it appear.

import type { ChatCommand } from '@connorhoehn/ui-components/social';
import { type AppChatCommandDeps, createDocumentAndWait } from './deps';
import { dispatchServerCommand } from './dispatch';

/** "Auth flow — login, MFA, session" → { title: "Auth flow", prompt: "login, MFA, session" }. */
export function parseDiagramText(text: string): { title: string; prompt: string } {
  const trimmed = text.trim();
  const m = /^(.+?)\s*(?:—|–|:)\s*(.+)$/s.exec(trimmed);
  if (m && m[1]!.trim() && m[2]!.trim()) return { title: m[1]!.trim(), prompt: m[2]!.trim() };
  return { title: 'Diagram', prompt: trimmed };
}

export function diagramCommand(deps: AppChatCommandDeps): ChatCommand {
  return {
    trigger: '/diagram',
    label: 'Draw a diagram with Haiku',
    hint: '<title> — <what to draw>, or just what to draw',
    description: 'Creates a diagram board bound to this conversation and has Haiku sketch what you describe. Put a title before an em dash or colon to name the board; otherwise it is called “Diagram”.',
    scope: () => !!deps.docsDomain,
    disabledHint: 'Documents are not available here',
    async run(ctx) {
      const { title, prompt } = parseDiagramText(ctx.argumentText);
      if (!prompt) throw new Error('Say what to draw: /diagram <title> — <description>');
      const created = await createDocumentAndWait(deps, {
        title,
        type: 'diagram',
        icon: '🧭',
        shape: 'diagram',
        channel: ctx.channel || undefined,
      });
      const outcome = await dispatchServerCommand(deps.apiBaseUrl, ctx, '/diagram', {
        text: prompt,
        argumentText: prompt,
        documentId: created.id,
        documentTitle: created.title,
        extra: { title },
      }, `/diagram ${ctx.argumentText.trim()}`);
      ctx.sidePanel.open({ kind: 'document', id: created.id, title: created.title });
      return outcome;
    },
  };
}

export default diagramCommand;
