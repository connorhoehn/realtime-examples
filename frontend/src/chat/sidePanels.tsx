// frontend/src/chat/sidePanels.tsx
//
// What can open BESIDE a conversation, by kind — the renderers the Messages
// page hands `<ChatSidePanelProvider>`. `document` is the app's page beside
// the chat; `graph` is the library's people/nodes graph, fed by platform-api
// (`GET /api/chat/panels/graph/:id`), which is how a server command's
// `result: { kind: 'panel', panel: { kind: 'graph', id } }` opens as a
// picture rather than as "nothing renders graph". An embedding project nests
// its own provider to add kinds; these are the two every deployment has.

import { createGraphPanelRenderer, type GraphPanelData } from '@connorhoehn/ui-components/graph';
import type { ChatSidePanelRef, ChatSidePanelRenderers } from '@connorhoehn/ui-components/social';
import { ChatSideDocument } from '../components/social/ChatSideDocument';

export interface AppSidePanelRendererOptions {
  /** platform-api origin. */
  apiBaseUrl: string;
  idToken: string | null;
  navigate: (path: string) => void;
}

/** Where a graph panel's data lives: the panel id, percent-encoded, under the dispatcher's panels route. */
export function graphPanelUrl(apiBaseUrl: string, panelId: string): string {
  return `${apiBaseUrl}/api/chat/panels/graph/${encodeURIComponent(panelId)}`;
}

/** The graph panel's loader: an authenticated GET whose JSON is the library's `GraphPanelData`. */
export function loadGraphPanel(apiBaseUrl: string, idToken: string | null): (panel: ChatSidePanelRef) => Promise<GraphPanelData> {
  return async (panel) => {
    const res = await fetch(graphPanelUrl(apiBaseUrl, panel.id), {
      headers: idToken ? { Authorization: `Bearer ${idToken}` } : {},
    });
    if (!res.ok) throw new Error(`Could not load this graph (${res.status})`);
    return (await res.json()) as GraphPanelData;
  };
}

/** The DM with one person, as the app spells it in the address bar. */
export function dmPathFor(userId: string): string {
  return `/social/chat/dm/${encodeURIComponent(userId)}`;
}

/**
 * The app's side-panel renderers. The frame — title, Open full page, close —
 * is the library's, so each body renders frameless and reports its live
 * title into the frame. Nothing here opens a person's PROFILE: the app has
 * no profile-by-id route (`/social/profile` is your own), so the graph's
 * people offer Message and not Open.
 */
export function buildAppSidePanelRenderers({ apiBaseUrl, idToken, navigate }: AppSidePanelRendererOptions): ChatSidePanelRenderers {
  return {
    document: (panel, api) => (
      <ChatSideDocument documentId={panel.id} onClose={api.close} frameless onTitleChange={api.setTitle} />
    ),
    graph: createGraphPanelRenderer({
      load: loadGraphPanel(apiBaseUrl, idToken),
      onMessagePerson: (id) => navigate(dmPathFor(id)),
      'data-testid': 'chat-graph-panel',
    }),
  };
}

export default buildAppSidePanelRenderers;
