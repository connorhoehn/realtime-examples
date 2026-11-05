// frontend/src/components/doc-editor/ReaderMode.tsx
//
// Executive briefing dashboard -- synthesized summary view that makes a
// collaborative document useful at a glance.  Two-column layout with
// main content cards (executive summary, decisions, action items, section
// summaries) and a sidebar (progress, participants, document stats).
//
// Layout container that composes sub-components:
//   - ReaderSummary (HeaderBanner, ExecutiveSummaryCard)
//   - ReaderSectionCard (KeyDecisionsCard, ActionItemsCard, SectionSummariesCard)
//
// Styling: `Card` + `SectionLabel` + `Avatar` + `StatusDot` composites from
// ui-components, Tailwind v4 token classes everywhere else — no inline
// `style={{...}}`, except the one truly dynamic numeric value (the progress
// bar's `width`), matching the ReviewMode precedent (2a43e3a9).
//
// One composite was considered and deliberately NOT used:
//  - `PresenceAvatars` renders per-user mode as a small badge glyph
//    (pencil/check/eye) on the avatar, not as a colored status dot. This
//    file's contributor bubbles use a colored dot keyed off `MODE_DOT_COLORS`
//    (green/amber/gray) — a different visual — so swapping in `PresenceAvatars`
//    would change the rendered layout, which this migration is scoped not to
//    do. `Avatar` + `StatusDot` (the same primitives `PresenceAvatars` itself
//    composes) render the original look directly instead.

import type { CSSProperties } from 'react';
import type { XmlFragment } from 'yjs';
import * as Y from 'yjs';
import type { Section, Participant, DocumentMeta, CommentThread } from '../../types/document';
import { type CollaborationProvider } from '@connorhoehn/realtime-modules/adapters/tiptap';
import { Avatar, Card, SectionLabel, StatusDot } from '@connorhoehn/ui-components/shared';
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import { HeaderBanner, ExecutiveSummaryCard, generateSummaryBullets } from './ReaderSummary';
import { KeyDecisionsCard, ActionItemsCard, SectionSummariesCard } from './ReaderSectionCard';

function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

interface ReaderModeProps {
  sections: Section[];
  participants: Participant[];
  meta: DocumentMeta;
  commentCounts?: Record<string, number>; // sectionId -> count
  /** Plain-text content extracted from each section's Y.XmlFragment */
  sectionContentTexts?: Record<string, string>;
  /** Threaded comments per section */
  comments?: Record<string, CommentThread[]>;
  /** Y.js fragment getter for rich-text rendering */
  getSectionFragment?: (sectionId: string) => XmlFragment | null;
  /** Y.Doc instance for collaboration */
  ydoc?: Y.Doc | null;
  /** Collaboration provider for awareness */
  provider?: CollaborationProvider | null;
}

// ---------------------------------------------------------------------------
// Shared classes
// ---------------------------------------------------------------------------

const sectionLabelClass = 'm-0 mb-3 text-xs font-semibold tracking-[0.05em] text-text-secondary';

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

function progressTone(pct: number): { text: string; bar: string } {
  if (pct >= 75) return { text: 'text-success', bar: 'bg-success' };
  if (pct >= 25) return { text: 'text-warning', bar: 'bg-warning' };
  return { text: 'text-danger', bar: 'bg-danger' };
}

const MODE_DOT_COLORS: Record<string, string> = {
  editor: '#10b981',
  reviewer: '#f59e0b',
  reader: '#94a3b8',
};

const MODE_LABELS: Record<string, string> = {
  editor: 'editing',
  reviewer: 'reviewing',
  reader: 'reading',
};

function deriveInitials(name: string): string {
  return name.split(' ').map((w) => w[0] ?? '').join('').toUpperCase().slice(0, 2);
}

// ---------------------------------------------------------------------------
// Sidebar sub-components
// ---------------------------------------------------------------------------

// Phase 51 / hub#60 — sticky-left table of contents.
// Renders one anchor link per section that scrolls to
// `#section-${section.id}` (added in ReaderSectionCard). Sticky so it
// remains visible while the operator scrolls long documents.
function TocCard({ sections }: { sections: Section[] }) {
  const handleClick = (e: React.MouseEvent<HTMLAnchorElement>, id: string): void => {
    // Smooth-scroll without disturbing browser history with a hash fragment.
    e.preventDefault();
    const target = document.getElementById(`section-${id}`);
    if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <aside data-testid="reader-toc" className="sticky top-4 self-start">
      <Card padding="sm" className="mb-3">
        <SectionLabel as="h3" className={sectionLabelClass}>
          Contents
        </SectionLabel>
        <nav>
          <ol className="m-0 flex list-none flex-col gap-1 p-0">
            {sections.map((s, i) => (
              <li key={s.id}>
                <a
                  href={`#section-${s.id}`}
                  data-testid={`toc-link-${s.id}`}
                  onClick={(e) => handleClick(e, s.id)}
                  className="block rounded border-l-2 border-l-transparent px-1.5 py-1 text-[13px] text-text-secondary no-underline transition-[background,border-left-color] duration-[80ms] hover:border-l-primary hover:bg-surface-panel"
                >
                  <span className="font-medium text-text-primary">{i + 1}.</span> {s.title || `Section ${i + 1}`}
                </a>
              </li>
            ))}
          </ol>
        </nav>
      </Card>
    </aside>
  );
}

function ProgressCard({
  reviewed,
  total,
}: {
  reviewed: number;
  total: number;
}) {
  const pct = total > 0 ? Math.round((reviewed / total) * 100) : 0;
  const tone = progressTone(pct);

  return (
    <Card padding="sm" className="mb-3">
      <SectionLabel as="h3" className={sectionLabelClass}>
        Progress
      </SectionLabel>
      <div className="mb-2 flex items-baseline gap-1">
        <span className={cn('text-[28px] font-bold leading-none', tone.text)}>{pct}%</span>
      </div>
      <div className="mb-1.5 h-2 overflow-hidden rounded bg-surface-emphasis">
        <div
          className={cn('h-full w-[var(--pct)] rounded transition-[width] duration-300 ease-in-out', tone.bar)}
          style={{ '--pct': `${pct}%` } as CSSProperties}
        />
      </div>
      <div className="text-xs text-text-secondary">
        {reviewed} of {total} items reviewed
      </div>
    </Card>
  );
}

function ContributorsCard({ participants, meta }: { participants: Participant[]; meta: DocumentMeta }) {
  // Deduplicate by userId, showing unique contributors
  const seen = new Set<string>();
  const contributors: { name: string; color: string; mode?: string; isOnline: boolean }[] = [];

  for (const p of participants) {
    const key = p.userId || p.clientId;
    if (seen.has(key)) continue;
    seen.add(key);
    contributors.push({ name: p.displayName, color: p.color, mode: p.mode, isOnline: true });
  }

  // Add document creator if not already in the list
  if (meta.createdBy && !seen.has(meta.createdBy)) {
    contributors.push({ name: meta.createdByName || meta.createdBy, color: 'var(--color-text-secondary, #6b7280)', isOnline: false });
  }

  return (
    <Card padding="sm" className="mb-3">
      <SectionLabel as="h3" className={sectionLabelClass}>
        Contributors
      </SectionLabel>
      {/* Bubble row */}
      <div className="mb-3 flex flex-wrap gap-1.5">
        {contributors.map((c, i) => (
          <div key={`${c.name}-${i}`} className="relative inline-flex">
            <Avatar
              name={c.name}
              initials={deriveInitials(c.name)}
              color={c.color}
              size={32}
              title={`${c.name}${c.mode ? ` (${MODE_LABELS[c.mode] ?? c.mode})` : ''}`}
              className="text-[11px]"
            />
            {c.isOnline && (
              <StatusDot
                color={MODE_DOT_COLORS[c.mode ?? 'reader'] ?? '#94a3b8'}
                size="xs"
                className="absolute -bottom-0.5 -right-0.5 rounded-full border-2 border-white"
              />
            )}
          </div>
        ))}
      </div>
      {/* Detail list */}
      <div className="flex flex-col gap-1.5">
        {contributors.map((c, i) => (
          <div key={`detail-${c.name}-${i}`} className="flex items-center gap-2 text-[13px]">
            <StatusDot
              color={c.isOnline ? (MODE_DOT_COLORS[c.mode ?? 'reader'] ?? '#94a3b8') : '#d1d5db'}
              size="xs"
            />
            <span className="flex-1 font-medium text-text-secondary">{c.name}</span>
            <span className="text-[11px] text-text-tertiary">
              {c.isOnline ? (MODE_LABELS[c.mode ?? ''] ?? 'online') : 'offline'}
            </span>
          </div>
        ))}
      </div>
    </Card>
  );
}

function DocumentStatsCard({
  sections,
  allItems,
  completedCount,
  commentCounts,
  meta,
}: {
  sections: Section[];
  allItems: import('../../types/document').TaskItem[];
  completedCount: number;
  commentCounts?: Record<string, number>;
  meta: DocumentMeta;
}) {
  const totalComments = commentCounts
    ? Object.values(commentCounts).reduce((a, b) => a + b, 0)
    : 0;

  const statRowClass = 'flex justify-between border-b border-border-subtle py-1 text-[13px] text-text-secondary';

  return (
    <Card padding="sm" className="mb-3">
      <SectionLabel as="h3" className={sectionLabelClass}>
        Document Info
      </SectionLabel>
      <div className={statRowClass}>
        <span className="text-text-secondary">Sections</span>
        <span className="font-semibold">{sections.length}</span>
      </div>
      <div className={statRowClass}>
        <span className="text-text-secondary">Total tasks</span>
        <span className="font-semibold">{allItems.length}</span>
      </div>
      <div className={statRowClass}>
        <span className="text-text-secondary">Completed</span>
        <span className="font-semibold text-success">{completedCount}</span>
      </div>
      {totalComments > 0 && (
        <div className={statRowClass}>
          <span className="text-text-secondary">Comments</span>
          <span className="font-semibold">{totalComments}</span>
        </div>
      )}
      {meta.createdAt && (
        <div className={statRowClass}>
          <span className="text-text-secondary">Created</span>
          <span className="text-xs font-medium">{formatDate(meta.createdAt)}</span>
        </div>
      )}
      {meta.updatedAt && (
        <div className={cn(statRowClass, 'border-b-0')}>
          <span className="text-text-secondary">Last changed</span>
          <span className="text-xs font-medium">{formatDate(meta.updatedAt)}</span>
        </div>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------

export default function ReaderMode({
  sections,
  participants,
  meta,
  commentCounts,
  sectionContentTexts,
  comments,
  getSectionFragment,
  ydoc,
  provider,
}: ReaderModeProps) {
  const allItems = sections.flatMap((s) => s.items);
  const reviewed = allItems.filter((i) => i.status !== 'pending').length;
  const completedCount = allItems.filter(
    (i) => i.status === 'acked' || i.status === 'done',
  ).length;

  const summaryBullets = generateSummaryBullets(allItems, sections);
  const showToc = sections.length >= 2;

  return (
    <div
      className={cn(
        'mx-auto grid gap-4',
        showToc ? 'max-w-[1300px] grid-cols-[200px_1fr_280px]' : 'max-w-[1100px] grid-cols-[1fr_280px]',
      )}
    >
      {/* Header spanning all columns */}
      <HeaderBanner meta={meta} participantCount={participants.length} />

      {/* Phase 51 / hub#60 — sticky-left TOC when 2+ sections exist. */}
      {showToc && <TocCard sections={sections} />}

      {/* Main content column */}
      <div>
        <ExecutiveSummaryCard
          bullets={summaryBullets}
          contentText={(() => {
            const summarySection = sections.find(s => s.type === 'summary');
            return summarySection ? sectionContentTexts?.[summarySection.id] : undefined;
          })()}
          fragment={(() => {
            const summarySection = sections.find(s => s.type === 'summary');
            return summarySection ? getSectionFragment?.(summarySection.id) : null;
          })()}
          ydoc={ydoc}
          provider={provider}
        />
        <KeyDecisionsCard sections={sections} />
        <ActionItemsCard allItems={allItems} />
        <SectionSummariesCard
          sections={sections}
          commentCounts={commentCounts}
          sectionContentTexts={sectionContentTexts}
          comments={comments}
          getSectionFragment={getSectionFragment}
          ydoc={ydoc}
          provider={provider}
        />
      </div>

      {/* Sidebar column */}
      <div>
        <ProgressCard reviewed={reviewed} total={allItems.length} />
        <ContributorsCard participants={participants} meta={meta} />
        <DocumentStatsCard
          sections={sections}
          allItems={allItems}
          completedCount={completedCount}
          commentCounts={commentCounts}
          meta={meta}
        />
      </div>
    </div>
  );
}
