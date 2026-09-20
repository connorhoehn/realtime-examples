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
import { createRunPanelRenderer, parseRunPanelId, sidePanelToSearch, type AgentRunResult, type ChatSidePanelRef, type ChatSidePanelRenderer, type ChatSidePanelRenderers } from '@connorhoehn/ui-components/social';
import { ChatSideDocument } from '../components/social/ChatSideDocument';
import ChatSidePipeline from '../components/social/ChatSidePipeline';
import { conversationPath } from './conversationPath';
import { loadRunPanel, readableSearch, runPagePath } from './runPanel';
import { parsePipelinePanelId, pipelinePagePath } from './pipelinePanel';

export interface AppSidePanelRendererOptions {
  /** platform-api origin. */
  apiBaseUrl: string;
  idToken: string | null;
  navigate: (path: string) => void;
  /** The signed-in person — a DM's path is spelled by the OTHER people in it. */
  me?: string;
  /** The chat command that starts a pipeline ("/doc"), from the server's own list. */
  commandFor?: (pipelineId: string) => string | undefined;
  /** Open a document beside the chat (the run panel's document row). */
  onOpenDocument?: (documentId: string) => void;
  /** Open a finished run's result — a panel beside the chat, a document, a link. */
  onOpenResult?: (result: AgentRunResult) => void;
  /** The authenticated live work graph; kept injectable so this registry stays presentation-only. */
  workGraphRenderer?: ChatSidePanelRenderer;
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
export function buildAppSidePanelRenderers({ apiBaseUrl, idToken, navigate, me = '', commandFor, onOpenDocument, onOpenResult, workGraphRenderer }: AppSidePanelRendererOptions): ChatSidePanelRenderers {
  return {
    document: (panel, api) => (
      <ChatSideDocument documentId={panel.id} onClose={api.close} frameless onTitleChange={api.setTitle} />
    ),
    graph: createGraphPanelRenderer({
      load: loadGraphPanel(apiBaseUrl, idToken),
      onMessagePerson: (id) => navigate(dmPathFor(id)),
      'data-testid': 'chat-graph-panel',
    }),
    // A run, condensed and read-only: the Activity feed and the card's "run"
    // link open THIS rather than leaving for the pipeline page. "Open full
    // run" is the page; "Open chat" is the conversation the run's card was
    // posted in, with the run still beside it.
    run: createRunPanelRenderer({
      load: loadRunPanel({ apiBaseUrl, idToken, commandFor }),
      onOpenFull: (panel) => {
        const ref = parseRunPanelId(panel.id);
        if (ref) navigate(runPagePath(ref.pipelineId, ref.runId));
      },
      onOpenChat: (panel, data) => {
        if (!data.channel) return;
        const search = sidePanelToSearch(panel);
        if (data.messageId) search.set('jump', data.messageId);
        navigate(`${conversationPath(data.channel, me)}?${readableSearch(search)}`);
      },
      onOpenDocument,
      onOpenResult,
      'data-testid': 'chat-run-panel',
    }),
    // A pipeline's STRUCTURE, as opposed to `run`'s account of one execution.
    // Someone saying "look at document-agent-review" in a thread had nowhere to
    // send you but the full editor, whose canvas is unreadable at panel width.
    pipeline: (panel, api) => (
      <ChatSidePipeline
        pipelineId={panel.id}
        onTitleChange={api.setTitle}
        onOpenNode={(pipelineId) => navigate(pipelinePagePath(pipelineId))}
      />
    ),
    ...(workGraphRenderer ? { 'work-graph': workGraphRenderer } : {}),
  };
}

/** Where a pipeline panel goes full-page. */
export function pipelinePanelFullPagePath(panel: ChatSidePanelRef): string | null {
  const id = parsePipelinePanelId(panel);
  return id ? pipelinePagePath(id) : null;
}

/** Where a run panel goes full-page — the frame's "Open full page" and the footer's "Open full run" agree. */
export function runPanelFullPagePath(panel: ChatSidePanelRef): string | null {
  const ref = parseRunPanelId(panel.id);
  return ref ? runPagePath(ref.pipelineId, ref.runId) : null;
}

export default buildAppSidePanelRenderers;
