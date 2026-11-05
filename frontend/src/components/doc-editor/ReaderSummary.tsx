// frontend/src/components/doc-editor/ReaderSummary.tsx
//
// Header banner and executive summary card for ReaderMode.
//
// Styling: `Card` + `SectionLabel` + `Inline` + `Prose` composites from
// ui-components, Tailwind v4 token classes everywhere else — no inline
// `style={{...}}`, matching ReaderMode.tsx / ReaderSectionCard.tsx.
//
// The purple accent-block background/border and the banner's gradient +
// blue top rule have no matching semantic Tone in the library, so — same
// precedent as ReaderSectionCard's TYPE_BADGE_CLASS — they keep their
// original literal values via Tailwind arbitrary-value classes rather than
// being forced onto a Tone that would render a different color.
//
// `Chip`/`StatusDot` were considered for the meta row and were deliberately
// NOT used: this banner already documents (see NO STATUS BADGE HERE, below)
// that a status indicator here would relitigate a removed, intentionally
// dead feature, and turning "N participants" into a badge changes the plain
// prose flow of the meta line for no behavioral reason.

import type { XmlFragment } from 'yjs';
import * as Y from 'yjs';
import type { DocumentMeta, Section, TaskItem } from '../../types/document';
import { TiptapEditor, type CollaborationProvider } from '@connorhoehn/realtime-modules/adapters/tiptap';
import { Card, Inline, Prose, SectionLabel } from '@connorhoehn/ui-components/shared';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function formatDate(iso: string): string {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
  } catch {
    return iso;
  }
}

function groupItems(items: TaskItem[]) {
  const pending: TaskItem[] = [];
  const completed: TaskItem[] = [];
  const rejected: TaskItem[] = [];
  for (const item of items) {
    if (item.status === 'rejected') rejected.push(item);
    else if (item.status === 'acked' || item.status === 'done') completed.push(item);
    else pending.push(item);
  }
  return { pending, completed, rejected };
}

export function generateSummaryBullets(
  allItems: TaskItem[],
  sections: Section[],
): string[] {
  const { pending, completed, rejected } = groupItems(allItems);
  const total = allItems.length;
  const bullets: string[] = [];

  if (total > 0) {
    const pct = Math.round((completed.length / total) * 100);
    bullets.push(
      `${total} action item${total !== 1 ? 's' : ''} identified, ${completed.length} completed (${pct}%).`,
    );
  } else {
    bullets.push('No action items recorded yet.');
  }

  const decisionSections = sections.filter((s) => s.type === 'decisions');
  const decisionItems = decisionSections.flatMap((s) => s.items);
  if (decisionItems.length > 0) {
    const decidedCount = decisionItems.filter(
      (i) => i.status === 'acked' || i.status === 'done',
    ).length;
    bullets.push(
      `${decisionItems.length} key decision${decisionItems.length !== 1 ? 's' : ''} recorded${decidedCount > 0 ? `, ${decidedCount} finalized` : ''}.`,
    );
  }

  if (pending.length > 0) {
    bullets.push(
      `${pending.length} item${pending.length !== 1 ? 's' : ''} still pending review.`,
    );
  }

  if (rejected.length > 0) {
    bullets.push(
      `${rejected.length} item${rejected.length !== 1 ? 's' : ''} rejected and need${rejected.length === 1 ? 's' : ''} revision.`,
    );
  }

  return bullets;
}

// ---------------------------------------------------------------------------
// HeaderBanner
// ---------------------------------------------------------------------------

export function HeaderBanner({
  meta,
  participantCount,
}: {
  meta: DocumentMeta;
  participantCount: number;
}) {
  // NO STATUS BADGE HERE.
  //
  // There used to be one, painted from `meta.status` — the Y.Doc scalar. That
  // value is dead: the document's status is owned by the lifecycle API now, and
  // its vocabulary is not even the same one ('in_review', 'changes_requested',
  // 'approved', 'finalized' — none of which this badge had a colour for). A
  // badge reading the CRDT would keep saying "draft" about an approved document
  // and "final" about one the server never finalized, which is the exact
  // two-sources-of-truth failure the lifecycle work exists to end.
  //
  // It is removed rather than rewired because DocumentHeader — which is on
  // screen above this banner in every mode, reader included — already renders
  // the server's status, its terminal-state note, and any unresolved legacy
  // 'final' claim. A second copy here could only ever agree redundantly or
  // disagree wrongly.
  return (
    <div className="col-span-full mb-4 rounded-t-lg border-t-[3px] border-t-primary bg-gradient-to-b from-[#f8fafc] to-white pt-5 pb-4 px-6">
      <div className="mb-1.5 flex items-center gap-3">
        <h1 className="flex-1 text-xl font-bold text-text-primary">
          {meta.title || 'Untitled Document'}
        </h1>
      </div>
      <Inline gap="xs" className="text-[12px] text-text-secondary">
        {meta.createdBy && <span>Created by {meta.createdByName || meta.createdBy}</span>}
        {meta.createdAt && <span>&middot; {formatDate(meta.createdAt)}</span>}
        {participantCount > 0 && (
          <span>
            &middot; {participantCount} participant{participantCount !== 1 ? 's' : ''}
          </span>
        )}
      </Inline>
    </div>
  );
}

// ---------------------------------------------------------------------------
// ExecutiveSummaryCard
// ---------------------------------------------------------------------------

export function ExecutiveSummaryCard({
  bullets,
  contentText,
  fragment,
  ydoc,
  provider,
}: {
  bullets: string[];
  contentText?: string;
  fragment?: XmlFragment | null;
  ydoc?: Y.Doc | null;
  provider?: CollaborationProvider | null;
}) {
  const hasFragment = fragment && ydoc;
  const hasContent = contentText && contentText.trim().length > 0;
  return (
    <Card padding="sm" className="mb-4">
      <SectionLabel
        as="h2"
        className="m-0 mb-3 text-xs font-semibold tracking-[0.05em] text-text-secondary"
      >
        Executive Summary
      </SectionLabel>
      {hasFragment ? (
        <div
          className={`rounded-md border-l-[3px] border-l-[#8b5cf6] bg-surface-panel px-3 py-1 ${
            bullets.length > 0 ? 'mb-3' : ''
          }`}
        >
          <TiptapEditor
            fragment={fragment}
            ydoc={ydoc}
            provider={provider ?? null}
            user={{ name: '', color: '' }}
            editable={false}
          />
        </div>
      ) : hasContent ? (
        <div
          className={`rounded-md border-l-[3px] border-l-[#8b5cf6] bg-surface-panel px-3 py-2 ${
            bullets.length > 0 ? 'mb-3' : ''
          }`}
        >
          <Prose size="sm" className="whitespace-pre-wrap">
            {contentText!.trim()}
          </Prose>
        </div>
      ) : null}
      <Prose size="sm" className="text-text-secondary">
        <ul className="m-0">
          {bullets.map((b, i) => (
            <li key={i}>{b}</li>
          ))}
        </ul>
      </Prose>
    </Card>
  );
}
