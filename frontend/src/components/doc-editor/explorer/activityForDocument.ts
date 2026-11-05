// frontend/src/components/doc-editor/explorer/activityForDocument.ts
//
// The app's activity bus (one `activity:broadcast` subscription for the whole
// app) as feed rows for one document, or for every document when none is
// open. Shared by the explorer's list-view feed and the workbench's Activity
// tab, so the two can never disagree about what happened.

import type { ActivityFeedItem } from '@connorhoehn/ui-components/shared';
import type { ActivityEvent } from '../../../hooks/useActivityBus';

function relative(iso: string): string {
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 0) return '';
  const m = Math.floor(ms / 60_000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

/** Bus events as feed rows. `detail.documentId` is the join to a document. */
export function activityForDocument(
  events: readonly ActivityEvent[],
  documentId: string | null,
  titles: Readonly<Record<string, string>>,
  limit = 12,
): ActivityFeedItem[] {
  return events
    .filter((e) => {
      const id = e.detail['documentId'];
      return documentId ? id === documentId : typeof id === 'string';
    })
    .slice(0, limit)
    .map((e) => {
      const id = e.detail['documentId'];
      const subject =
        (typeof e.detail['title'] === 'string' && e.detail['title']) ||
        (typeof id === 'string' && titles[id]) ||
        'a document';
      return {
        id: e.id,
        actor: e.displayName ?? 'Someone',
        action: e.eventType.replace(/[:_.]/g, ' '),
        subject,
        timeLabel: relative(e.timestamp),
        kind: e.eventType.includes('comment') ? 'comment' : e.eventType.includes('decision') ? 'decision' : 'status',
      };
    });
}
