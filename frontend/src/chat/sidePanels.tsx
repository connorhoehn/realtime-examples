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
import { InlineAlert } from '@connorhoehn/ui-components';
import { sidePanelToSearch, type AgentRunResult, type ChatSidePanelRef, type ChatSidePanelRenderer, type ChatSidePanelRenderers } from '@connorhoehn/ui-components/social';
import { ChatSideDocument } from '../components/social/ChatSideDocument';
import { conversationPath } from './conversationPath';
import { libraryRunPanelRenderer, loadRunPanel, parseRunPanelId, readableSearch, runPagePath, type CreateRunPanelRendererOptions } from './runPanel';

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
export function buildAppSidePanelRenderers({ apiBaseUrl, idToken, navigate, me = '', commandFor, onOpenDocument, onOpenResult }: AppSidePanelRendererOptions): ChatSidePanelRenderers {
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
    run: runPanelRenderer({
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
  };
}

/** Where a run panel goes full-page — the frame's "Open full page" and the footer's "Open full run" agree. */
export function runPanelFullPagePath(panel: ChatSidePanelRef): string | null {
  const ref = parseRunPanelId(panel.id);
  return ref ? runPagePath(ref.pipelineId, ref.runId) : null;
}

// TODO(uic ≥ 2.239): call `createRunPanelRenderer` from `@connorhoehn/ui-components/social`
// directly once the installed build exports it (2.238.0 does not). Until the
// repin, a build without it still registers the kind — with a body that says
// so — rather than an "No view registered for run" empty state.
function runPanelRenderer(options: CreateRunPanelRendererOptions): ChatSidePanelRenderer {
  const create = libraryRunPanelRenderer();
  if (create) return create(options);
  return (panel) => {
    const ref = parseRunPanelId(panel.id);
    return (
      <div className="p-3" data-testid="chat-run-panel-unavailable" data-pipeline-id={ref?.pipelineId} data-run-id={ref?.runId}>
        <InlineAlert tone="info">This build cannot show a run beside the chat yet — open it in full instead.</InlineAlert>
      </div>
    );
  };
}

export default buildAppSidePanelRenderers;
