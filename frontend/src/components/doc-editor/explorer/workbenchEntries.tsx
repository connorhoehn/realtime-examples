// frontend/src/components/doc-editor/explorer/workbenchEntries.tsx
//
// The workbench's parts as the FOLDED side column shows them: one icon each
// for the agent task (only while there is one), comments and details, with a
// badge where something needs someone. `ContextColumn` renders these in place
// of the single workbench icon (`ContextColumnPanel.entries`), and pressing
// one opens the column to the workbench on that part.

import type { ReactNode } from 'react';
import {
  ActivityIcon,
  BranchIcon,
  CommentIcon,
  type FileKind,
} from '@connorhoehn/ui-components/shared';
import { type ContextColumnEntry } from '@connorhoehn/ui-components/shared';
import { PhoneIcon } from '@connorhoehn/ui-components/shared';
import type { RunDraftPhase } from '@connorhoehn/realtime-modules/client/documents';
import type { StoredDocumentTask, WorkbenchTabId } from '../editorShellBinding';

export interface WorkbenchEntriesInput {
  kind: FileKind;
  task?: StoredDocumentTask | undefined;
  /** Open comment threads the page reported. */
  openComments?: number | undefined;
  /**
   * A draft run on this document is live in the Run draft pane. The task
   * then reads there, so the workbench does not show a second one.
   */
  runDraftLive?: boolean | undefined;
}

/** Task statuses that still want someone's eye: not finished, not stopped. */
const TASK_LIVE = new Set<StoredDocumentTask['status']>(['queued', 'running', 'paused', 'awaiting']);

export function workbenchEntries({ kind, task, openComments, runDraftLive }: WorkbenchEntriesInput): ContextColumnEntry[] {
  const entries: ContextColumnEntry[] = [];
  if (task && !runDraftLive) {
    entries.push({
      id: 'task',
      label: task.status === 'failed' ? `Agent task failed: ${task.title}` : `Agent task: ${task.title}`,
      icon: <ActivityIcon size={14} /> as ReactNode,
      ...(TASK_LIVE.has(task.status) || task.status === 'failed' ? { badge: 1 } : {}),
    });
  }
  // Comments. Comments take
  // the library's `CommentIcon` (a bubble with lines), not `ChatIcon` — the
  // page's conversation panel sits on the same rail with the plain bubble, and
  // two identical bubbles read as one thing. (`QuoteIcon` read as "55".)
  // Details has no icon of its own on the folded strip: the editor head's (i)
  // opens it (R3.3), and the Folders mockup's strip carries only the parts
  // with something in them. `kind` stays in the input for callers.
  // A page's comments have their own tab in the editor, with the open count
  // on it (the Folders mockup, WS-H): the folded column shows no second
  // comments icon for a page. Other kinds keep it — it is their way in.
  if (kind === 'page') return entries;
  entries.push({
    id: 'comments',
    label: 'Comments',
    icon: <CommentIcon size={14} /> as ReactNode,
    ...(openComments ? { badge: openComments } : {}),
  });
  return entries;
}

/** Which workbench tab a strip entry opens to. The task card sits above every tab; Activity is where its progress reads. */
export function workbenchTabForEntry(entryId: string): WorkbenchTabId {
  if (entryId === 'comments') return 'comments';
  if (entryId === 'task') return 'activity';
  return 'details';
}

export interface RunDraftEntryInput {
  /** `useRunDraft`'s phase for the document's current draft. */
  phase: RunDraftPhase;
  /** The dispatched run is still going (or its status is not known yet). */
  runLive: boolean;
}

/**
 * The Run draft pane's icon on the folded strip: badged while something waits
 * on someone — a saved draft nobody has dispatched, a dispatch in flight or
 * unconfirmed, a live run. A finished run, or no draft, carries no badge.
 */
export function runDraftEntry({ phase, runLive }: RunDraftEntryInput): { label: string; icon: ReactNode; badge?: number } {
  const badged = phase === 'draft' || phase === 'dispatching' || phase === 'unconfirmed' || (phase === 'dispatched' && runLive);
  // The label is also the column's tab text, so it stays short; the state
  // reads in the pane's header and the badge says whether it needs someone.
  return {
    label: 'Run draft',
    // The bare branch glyph at the strip's icon size, like the chat icon above
    // it — not a tinted box (the Folders mockup, WS-H).
    icon: <BranchIcon size={16} /> as ReactNode,
    ...(badged ? { badge: 1 } : {}),
  };
}

export interface CallEntryInput {
  /** Which call surface the slot holds. */
  surface: 'start' | 'settings' | 'panel' | null;
  /** In the call: the strip shows how many people are on it. */
  inCall: boolean;
  participantCount: number;
}

/**
 * The document call's tab and strip icon. Its label is the surface's own
 * title ("Start a call", "Call settings", "Call"), and the in-call count rides
 * as the badge so a folded column still says the call is going.
 */
export function callEntry({ surface, inCall, participantCount }: CallEntryInput): { label: string; icon: ReactNode; badge?: number } {
  const label = surface === 'start' ? 'Start a call' : surface === 'settings' ? 'Call settings' : 'Call';
  return {
    label,
    icon: <PhoneIcon size={16} /> as ReactNode,
    ...(inCall && participantCount > 0 ? { badge: participantCount } : {}),
  };
}
