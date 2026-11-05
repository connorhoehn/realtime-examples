// frontend/src/chat/documentComposer.ts
//
// The pure half of a document's composer (useDocumentComposer): why Agent is
// off on a diagram, a page task as the strip reports it, the Agent-mode
// instruction without its prefix, and the slash commands a page offers. Pure,
// so the mapping from a run's phase to words and the command list are
// testable without a socket or a DOM.

import type { AgentTaskStatus } from '@connorhoehn/ui-components/shared';
import type { ComposedMessage, ComposerCommand } from '@connorhoehn/ui-components/social/rich-composer';
import { chatCommandsToComposer, type AgentRunPhase, type ChatCommandScopeContext } from '@connorhoehn/ui-components/social';
import { editorDocumentCommands } from './commands/editorCommands';
import { PLATFORM_API_URL } from '../utils/platformApi';
import type { AgentRunStatus } from '../hooks/useAgentRunStatus';
import type { DocumentTaskReport } from '../components/doc-editor/editorShellBinding';

/**
 * Why Agent is off on a diagram. True today: the document agent edits a
 * page's blocks, and `diagram-generate` only draws a new board from a chat.
 */
export const DIAGRAM_AGENT_UNAVAILABLE =
  'The agent can’t edit diagrams yet — no pipeline changes a board.';

/** A task this tab started on the page. */
export type PageTask =
  | { id: string; kind: 'edit'; instruction: string; startedAt: number; runId: string; pipelineId: string }
  | { id: string; kind: 'deck'; startedAt: number; status: 'running' | 'done' | 'failed'; reason?: string };

/** The run card's phase, as the strip's status. */
export function taskStatusOfRun(phase: AgentRunPhase | undefined): AgentTaskStatus {
  switch (phase) {
    case 'running': return 'running';
    case 'awaiting_approval': return 'awaiting';
    case 'completed': return 'done';
    case 'failed': return 'failed';
    case 'rejected': return 'stopped';
    case 'received':
    default: return 'queued';
  }
}

const clip = (text: string, max = 48) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);

/**
 * The task as the strip and the workbench show it. Pure, so the mapping from a
 * run's phase to words is testable without a socket.
 */
export function pageTaskReport(
  task: PageTask,
  runStatus: AgentRunStatus | undefined,
  runHref?: (pipelineId: string, runId: string) => string,
): DocumentTaskReport {
  if (task.kind === 'deck') {
    return {
      title: 'Making a deck from this page',
      status: task.status,
      phase: task.status === 'running' ? 'Drafting slides' : task.status === 'done' ? 'Opened the deck' : (task.reason ?? 'Failed'),
      startedAt: task.startedAt,
    };
  }
  const status = taskStatusOfRun(runStatus?.phase);
  const phase = status === 'queued' ? 'Starting'
    : status === 'running' ? (runStatus?.stepLabel ?? 'Editing the page')
      : status === 'awaiting' ? (runStatus?.detail ?? 'Waiting for approval')
        : status === 'done' ? (runStatus?.suggestion ? 'Suggested — review it on the page' : (runStatus?.detail ?? 'Edited the page'))
          : (runStatus?.detail ?? (status === 'failed' ? 'Failed' : 'Stopped'));
  return {
    title: `Editing: ${clip(task.instruction)}`,
    status,
    phase,
    startedAt: task.startedAt,
    ...(runHref ? { runHref: runHref(task.pipelineId, task.runId) } : {}),
  };
}

/**
 * The composer's text in Agent mode, without the `/agent` prefix the
 * switchable composer adds for the chat router — or a typed `/doc`, which in
 * this mode names the agent that is about to run anyway.
 */
export function pageAgentInstruction(message: Pick<ComposedMessage, 'text'>): string {
  return message.text.replace(/^\s*\/(?:agent|doc)\b\s*/i, '').trim();
}

export interface DocumentDockCommandInput {
  documentId: string;
  displayName: string;
  idToken: string | null;
  userId?: string;
  chatChannel?: string;
  /** Set on a diagram: `/doc` is listed, disabled, with this as its hint. */
  agentUnavailableReason?: string;
  apiBaseUrl?: string;
}

/**
 * The dock's slash commands: the editor registry, scoped to THIS document as
 * the open one (`/doc`'s `document-open` scope), in the composer's shape. Pure,
 * so a test can read the list without a socket.
 */
export function documentDockCommands({
  documentId, displayName, idToken, userId = '', chatChannel = '', agentUnavailableReason, apiBaseUrl = PLATFORM_API_URL,
}: DocumentDockCommandInput): ComposerCommand[] {
  const ctx: ChatCommandScopeContext = {
    channel: chatChannel,
    user: { id: userId, displayName },
    idToken,
    sidePanel: { current: { kind: 'document', id: documentId }, open: () => {}, close: () => {} },
  };
  return chatCommandsToComposer(editorDocumentCommands(apiBaseUrl), ctx).map((command) => (
    agentUnavailableReason && command.trigger === '/doc'
      ? { ...command, disabled: true, hint: agentUnavailableReason }
      : command
  ));
}
