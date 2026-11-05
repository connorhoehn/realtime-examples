// frontend/src/components/doc-editor/ReaderSectionCard.tsx
//
// Renders section summaries in ReaderMode: expandable sections with
// rich-text content, task items, and comments preview.
//
// Styling: `Card` + `SectionLabel` + `Chip` composites from ui-components,
// Tailwind v4 token classes everywhere else — no inline `style={{...}}`.
//
// A few composites were considered and deliberately NOT used:
//  - `CollapsibleSection` still renders a bordered accordion row. The two
//    toggle rows here (the Pending/Completed/Rejected group header and the
//    per-section row) are `Disclosure variant="plain" density="compact"`
//    (ui-components 2.351.0) — `plain` is the variant that drops the outer
//    border and the summary tint, which is exactly what kept them as plain
//    `<button>`s until now. Both stay controlled and render their body only
//    while open, so a collapsed section still mounts no TiptapEditor.
//  - `StatusPill` adds a dot indicator and a border that this file's plain
//    tinted badges never had; `Chip` (tone-based, no border/dot) is the
//    closer match for the count/priority badges below.
//  - `Stack`/`Inline`/`Text` default to `align="center"`/`wrap` behaviour
//    that doesn't match every row here (e.g. the decisions list is
//    `align="start"`, the comment row was `flex-wrap: nowrap`), so plain
//    `flex` + token classes were kept to avoid changing computed layout.
//  - The five section-type badge colors (summary/tasks/decisions/notes/
//    custom) have no matching semantic Tone in the library (decisions'
//    pink especially), so they keep their original literal hex via
//    Tailwind arbitrary-value classes rather than being forced onto a
//    Tone that would render a different color.

import { useState } from 'react';
import type { XmlFragment } from 'yjs';
import * as Y from 'yjs';
import type { Section, TaskItem, CommentThread } from '../../types/document';
import { TiptapEditor, type CollaborationProvider } from '@connorhoehn/realtime-modules/adapters/tiptap';
import { Card, Chip, Disclosure, SectionLabel } from '@connorhoehn/ui-components/shared';
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import { getRenderer } from '../../renderers';
import DefaultRenderer from '../../renderers/default/DefaultRenderer';

function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

// ---------------------------------------------------------------------------
// Tone maps
// ---------------------------------------------------------------------------

type StateTone = 'warning' | 'success' | 'danger';

const STATUS_TONE: Record<TaskItem['status'], StateTone> = {
  pending: 'warning',
  done: 'success',
  acked: 'success',
  rejected: 'danger',
};

const PRIORITY_TONE: Record<NonNullable<TaskItem['priority']>, 'danger' | 'warning' | 'neutral'> = {
  high: 'danger',
  medium: 'warning',
  low: 'neutral',
};

const BORDER_TONE_CLASS: Record<StateTone, string> = {
  warning: 'border-l-warning',
  success: 'border-l-success',
  danger: 'border-l-danger',
};

const TEXT_TONE_CLASS: Record<StateTone, string> = {
  warning: 'text-warning-fg',
  success: 'text-success-fg',
  danger: 'text-danger-fg',
};

// Section-type badge colors have no matching semantic Tone (there's no
// "pink" tone, in particular), so they keep their original literal values
// via Tailwind arbitrary-value classes instead of a Tone lookup.
const TYPE_BADGE_CLASS: Record<string, string> = {
  summary: 'bg-[#e0e7ff] text-[#4338ca]',
  tasks: 'bg-[#dbeafe] text-[#1e40af]',
  decisions: 'bg-[#fce7f3] text-[#9d174d]',
  notes: 'bg-[#f0fdf4] text-[#166534]',
  custom: 'bg-[#f3f4f6] text-[#6b7280]',
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function statusIcon(status: TaskItem['status']): string {
  switch (status) {
    case 'acked':
    case 'done':
      return '✅';
    case 'rejected':
      return '❌';
    default:
      return '⬜';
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

// ---------------------------------------------------------------------------
// CollapsibleGroup (used by ActionItemsCard)
// ---------------------------------------------------------------------------

function CollapsibleGroup({
  label,
  count,
  tone,
  defaultOpen,
  children,
}: {
  label: string;
  count: number;
  tone: StateTone;
  defaultOpen: boolean;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <Disclosure
      variant="plain"
      density="compact"
      open={open}
      onToggle={setOpen}
      className="mb-2"
      summaryClassName="gap-1.5 px-0 py-1 text-[13px] font-semibold text-text-secondary hover:bg-transparent"
      bodyClassName="px-0 py-0 pl-4 mt-1"
      summary={
        <span className="flex items-center gap-1.5">
          <span className={TEXT_TONE_CLASS[tone]}>{label}</span>
          <Chip tone={tone} size="sm" className="rounded-full">
            {count}
          </Chip>
        </span>
      }
    >
      {open ? children : null}
    </Disclosure>
  );
}

// ---------------------------------------------------------------------------
// ItemRow
// ---------------------------------------------------------------------------

function ItemRow({
  item,
  variant,
}: {
  item: TaskItem;
  variant: 'pending' | 'completed' | 'rejected';
}) {
  const tone: StateTone =
    variant === 'pending' ? 'warning' : variant === 'completed' ? 'success' : 'danger';

  return (
    <div
      className={cn(
        'flex items-center gap-2 py-[5px] px-2 mb-1 border-l-[3px] rounded-r',
        BORDER_TONE_CLASS[tone],
        variant === 'pending' ? 'bg-warning-bg' : 'bg-surface',
      )}
    >
      <span
        className={cn(
          'text-[13px] flex-1',
          variant === 'completed' ? 'line-through text-text-tertiary' : 'text-text-secondary',
        )}
      >
        {item.text}
      </span>

      {item.priority && (
        <Chip tone={PRIORITY_TONE[item.priority]} size="xs" uppercase className="rounded-full shrink-0">
          {item.priority}
        </Chip>
      )}

      {item.ackedBy && (
        <span className="text-[11px] text-text-tertiary shrink-0">{item.ackedBy}</span>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// KeyDecisionsCard
// ---------------------------------------------------------------------------

export function KeyDecisionsCard({ sections }: { sections: Section[] }) {
  const decisionSections = sections.filter((s) => s.type === 'decisions');
  const items = decisionSections.flatMap((s) => s.items);

  return (
    <Card padding="sm" className="mb-4">
      <SectionLabel
        as="h2"
        className="m-0 mb-3 text-xs font-semibold tracking-[0.05em] text-text-secondary"
      >
        Key Decisions
      </SectionLabel>
      {items.length === 0 ? (
        <div className="text-[13px] text-text-tertiary italic">No decisions recorded</div>
      ) : (
        <div className="flex flex-col gap-1.5">
          {items.map((item) => (
            <div key={item.id} className="flex items-start gap-2 text-[13px] text-text-secondary">
              <span className="shrink-0">{statusIcon(item.status)}</span>
              <span>{item.text}</span>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// ActionItemsCard
// ---------------------------------------------------------------------------

export function ActionItemsCard({ allItems }: { allItems: TaskItem[] }) {
  const { pending, completed, rejected } = groupItems(allItems);

  return (
    <Card padding="sm" className="mb-4">
      <SectionLabel
        as="h2"
        className="m-0 mb-3 text-xs font-semibold tracking-[0.05em] text-text-secondary"
      >
        Action Items
      </SectionLabel>

      {allItems.length === 0 ? (
        <div className="text-[13px] text-text-tertiary italic">No action items yet</div>
      ) : (
        <>
          {pending.length > 0 && (
            <CollapsibleGroup
              label="Pending"
              count={pending.length}
              tone={STATUS_TONE.pending}
              defaultOpen={true}
            >
              {pending.map((item) => (
                <ItemRow key={item.id} item={item} variant="pending" />
              ))}
            </CollapsibleGroup>
          )}

          {completed.length > 0 && (
            <CollapsibleGroup
              label="Completed"
              count={completed.length}
              tone={STATUS_TONE.done}
              defaultOpen={false}
            >
              {completed.map((item) => (
                <ItemRow key={item.id} item={item} variant="completed" />
              ))}
            </CollapsibleGroup>
          )}

          {rejected.length > 0 && (
            <CollapsibleGroup
              label="Rejected"
              count={rejected.length}
              tone={STATUS_TONE.rejected}
              defaultOpen={false}
            >
              {rejected.map((item) => (
                <ItemRow key={item.id} item={item} variant="rejected" />
              ))}
            </CollapsibleGroup>
          )}
        </>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// SectionSummariesCard
// ---------------------------------------------------------------------------

export function SectionSummariesCard({
  sections,
  commentCounts,
  sectionContentTexts,
  comments,
  getSectionFragment,
  ydoc,
  provider,
}: {
  sections: Section[];
  commentCounts?: Record<string, number>;
  sectionContentTexts?: Record<string, string>;
  comments?: Record<string, CommentThread[]>;
  getSectionFragment?: (sectionId: string) => XmlFragment | null;
  ydoc?: Y.Doc | null;
  provider?: CollaborationProvider | null;
}) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  const toggle = (id: string) =>
    setExpanded((prev) => ({ ...prev, [id]: !prev[id] }));

  return (
    <Card padding="sm" className="mb-4">
      <SectionLabel
        as="h2"
        className="m-0 mb-3 text-xs font-semibold tracking-[0.05em] text-text-secondary"
      >
        Section Summaries
      </SectionLabel>
      {sections.length === 0 ? (
        <div className="text-[13px] text-text-tertiary italic">No sections</div>
      ) : (
        <div className="flex flex-col gap-0.5">
          {sections.map((section) => {
            const done = section.items.filter(
              (i) => i.status === 'acked' || i.status === 'done',
            ).length;
            const total = section.items.length;
            const commentCount = commentCounts?.[section.id] ?? 0;
            const sectionContent = sectionContentTexts?.[section.id] ?? '';
            const sectionComments = comments?.[section.id] ?? [];
            const isOpen = !!expanded[section.id];
            const hasContent = sectionContent.trim().length > 0;
            const typeBadgeClass = TYPE_BADGE_CLASS[section.type] ?? TYPE_BADGE_CLASS.custom;
            // Section types with a dedicated read-mode renderer (checklist,
            // decisions, tasks, file-upload, diagram, link-block, rich-text)
            // dispatch through the registry so custom sections render the
            // same way here as they do via SectionBlock's 'editor' dispatch
            // — otherwise every section fell through to the raw Tiptap +
            // plain task-item list below regardless of type.
            const CustomReader = getRenderer(section.sectionType ?? section.type, 'reader');
            const hasCustomReader = !!CustomReader && CustomReader !== DefaultRenderer;

            return (
              <div
                key={section.id}
                id={`section-${section.id}`}
                data-testid={`reader-section-${section.id}`}
              >
                <Disclosure
                  variant="plain"
                  density="compact"
                  open={isOpen}
                  onToggle={() => toggle(section.id)}
                  summaryClassName={cn(
                    'gap-2 rounded-md px-1.5 py-2 text-[13px] text-text-secondary transition-colors duration-100',
                    isOpen && 'bg-surface-panel',
                  )}
                  bodyClassName="px-0 py-0"
                  summary={
                    <span className="flex items-center gap-2">
                      <span className="flex-1 text-left font-semibold">{section.title}</span>
                      <span
                        className={cn(
                          'text-[10px] font-semibold px-2 py-px rounded-full capitalize shrink-0',
                          typeBadgeClass,
                        )}
                      >
                        {section.type}
                      </span>
                      {total > 0 && (
                        <span className="text-[11px] text-text-secondary shrink-0">
                          {done}/{total} done
                        </span>
                      )}
                      {commentCount > 0 && (
                        <span className="text-[11px] text-text-secondary shrink-0">
                          {commentCount} comment{commentCount !== 1 ? 's' : ''}
                        </span>
                      )}
                    </span>
                  }
                >
                  {isOpen && (
                  <div className="pl-6 pb-2">
                    {hasCustomReader && CustomReader ? (
                      <div
                        className={cn(
                          'py-1 px-2.5 bg-surface-panel rounded border-l-2 border-l-border-emphasis',
                          (section.items.length > 0 || sectionComments.length > 0) && 'mb-2',
                        )}
                      >
                        <CustomReader
                          section={section}
                          viewMode="reader"
                          editable={false}
                          fragment={getSectionFragment?.(section.id) ?? null}
                          ydoc={ydoc ?? null}
                          provider={provider ?? null}
                        />
                      </div>
                    ) : (
                      <>
                        {/* Rich-text content */}
                        {(() => {
                          const frag = getSectionFragment?.(section.id);
                          if (frag && ydoc) {
                            return (
                              <div
                                className={cn(
                                  'py-1 px-2.5 bg-surface-panel rounded border-l-2 border-l-border-emphasis',
                                  section.items.length > 0 && 'mb-2',
                                )}
                              >
                                <TiptapEditor
                                  fragment={frag}
                                  ydoc={ydoc}
                                  provider={provider ?? null}
                                  user={{ name: '', color: '' }}
                                  editable={false}
                                />
                              </div>
                            );
                          }
                          if (hasContent) {
                            return (
                              <div
                                className={cn(
                                  'text-[13px] text-text-secondary leading-relaxed whitespace-pre-wrap py-2 px-2.5 bg-surface-panel rounded border-l-2 border-l-border-emphasis',
                                  section.items.length > 0 && 'mb-2',
                                )}
                              >
                                {sectionContent.trim()}
                              </div>
                            );
                          }
                          return null;
                        })()}

                        {/* Task items */}
                        {section.items.map((item) => (
                          <div
                            key={item.id}
                            className="flex items-center gap-1.5 py-[3px] text-xs text-text-secondary"
                          >
                            <span className="shrink-0">{statusIcon(item.status)}</span>
                            <span
                              className={
                                item.status === 'acked' || item.status === 'done' ? 'line-through' : undefined
                              }
                            >
                              {item.text}
                            </span>
                          </div>
                        ))}
                      </>
                    )}

                    {/* Comments summary */}
                    {sectionComments.length > 0 && (
                      <div className="mt-2 pt-1.5 border-t border-border-subtle">
                        <div className="text-[11px] font-semibold text-text-tertiary mb-1">
                          Comments ({commentCount})
                        </div>
                        {sectionComments.slice(0, 3).map((c) => (
                          <div key={c.id} className="text-xs text-text-secondary py-0.5 flex gap-1.5">
                            <span className="font-semibold text-text-secondary shrink-0">
                              {c.displayName}:
                            </span>
                            <span className="overflow-hidden text-ellipsis whitespace-nowrap">
                              {c.text}
                            </span>
                          </div>
                        ))}
                        {sectionComments.length > 3 && (
                          <div className="text-[11px] text-text-tertiary mt-0.5">
                            +{sectionComments.length - 3} more
                          </div>
                        )}
                      </div>
                    )}

                    {/* Empty state — custom renderers show their own "no content" state */}
                    {!hasCustomReader && !hasContent && section.items.length === 0 && sectionComments.length === 0 && (
                      <div className="text-xs text-text-tertiary italic">No content in this section</div>
                    )}
                  </div>
                  )}
                </Disclosure>
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
}
