// frontend/src/components/doc-editor/explorer/workbenchEntries.tsx
//
// The workbench's parts as the FOLDED side column shows them: one icon each
// for the agent task (only while there is one), comments and details, with a
// badge where something needs someone. `ContextColumn` renders these in place
// of the single workbench icon (`ContextColumnPanel.entries`), and pressing
// one opens the column to the workbench on that part.

import type { ReactNode } from 'react';
import { ActivityIcon, CommentIcon, FileKindMark, type ContextColumnEntry, type FileKind } from '@connorhoehn/ui-components';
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
  // The mockups' order: the file (details) then its comments. Comments take
  // the library's `CommentIcon` (a bubble with lines), not `ChatIcon` — the
  // page's conversation panel sits on the same rail with the plain bubble, and
  // two identical bubbles read as one thing. (`QuoteIcon` read as "55".)
  entries.push({
    id: 'details',
    label: 'Details',
    icon: <FileKindMark kind={kind} size="sm" /> as ReactNode,
  });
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
  const label = phase === 'draft' ? 'Run draft: not dispatched'
    : phase === 'dispatching' || phase === 'unconfirmed' ? 'Run draft: dispatching'
      : phase === 'dispatched' ? (runLive ? 'Run draft: running' : 'Run draft: finished')
        : 'Run draft';
  const badged = phase === 'draft' || phase === 'dispatching' || phase === 'unconfirmed' || (phase === 'dispatched' && runLive);
  return {
    label,
    icon: <FileKindMark kind="workflow" size="sm" /> as ReactNode,
    ...(badged ? { badge: 1 } : {}),
  };
}
