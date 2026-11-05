// frontend/src/chat/conversationTab.ts
//
// Which view of a conversation the URL asks for: `?tab=documents`, `?tab=pins`…
// so a view can be linked to and survives a reload. Files are listed inside
// Documents (ui-components 2.407.38 — one tab for both), so `?tab=files`, the
// old link, resolves to `documents` and nothing that points at it breaks.
// No `tab`, or one that is not a view, is the chat itself.

import type { ConversationFeature } from '@connorhoehn/ui-components/social';

const VIEWS: readonly ConversationFeature[] = ['chat', 'files', 'documents', 'pins', 'members', 'mentions', 'calls'];

export function conversationViewFromTab(tab: string | null | undefined): ConversationFeature {
  if (tab === 'files') return 'documents';
  return VIEWS.includes(tab as ConversationFeature) ? (tab as ConversationFeature) : 'chat';
}

/** The URL for `view`: `tab` set, or removed for the chat. Other params kept. */
export function conversationTabToSearch(view: ConversationFeature, prev: URLSearchParams): URLSearchParams {
  const next = new URLSearchParams(prev);
  const tab = conversationViewFromTab(view);
  if (tab === 'chat') next.delete('tab');
  else next.set('tab', tab);
  return next;
}
