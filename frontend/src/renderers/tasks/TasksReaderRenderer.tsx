// frontend/src/renderers/tasks/TasksReaderRenderer.tsx
//
// Reader-mode renderer for sectionType='tasks'.
// Compact status-grouped list for individual section cards.
// Supports inline status updates when onUpdateItem is provided.
//
// Styling: `Chip` (due-date badge, quick-status affordance) + `StatusDot`
// (priority dot) composites from ui-components, plus `toneVar` for the one
// dynamic color the StatusDot needs, Tailwind v4 token classes everywhere
// else — no inline `style={{...}}`.
//
// Two things were considered and deliberately NOT used:
//  - `Checkbox`: the status toggle here is a round, tone-colored ring that
//    fills solid and shows a checkmark when done, and doubles as the anchor
//    for a hover-revealed full status `<select>` — a different control from
//    Checkbox's square `accent-primary` input. Swapping it in would change
//    the rendered widget, so it stays a plain `<button>` with token classes,
//    matching the ReaderSectionCard precedent (3bce8b72) for its own
//    hand-rolled toggle rows.
//  - `Avatar`: always renders white initials text (see Avatar.tsx), but this
//    file's assignee badge is dark indigo text on a light indigo tint — white
//    text on that light background would fail contrast, and indigo has no
//    matching semantic Tone either. Kept as a plain span with the original
//    literal colors via Tailwind arbitrary-value classes, matching how
//    ReaderSectionCard kept its own no-Tone-match section-type badges.

import { useState } from 'react';
import type { TaskItem } from '../../types/document';
import type { SectionRendererProps } from '../types';
import { formatDayShort, isBeforeToday } from '../../lib/dateOnly';
import { Chip, StatusDot, toneVar, type ChipTone } from '@connorhoehn/ui-components';
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

// ---------------------------------------------------------------------------
// Tone maps
// ---------------------------------------------------------------------------

const STATUS_RING_CLASS: Record<TaskItem['status'], string> = {
  pending: 'border-warning',
  acked: 'border-info',
  done: 'border-success',
  rejected: 'border-danger',
};

const STATUS_FILL_CLASS: Record<TaskItem['status'], string> = {
  pending: 'bg-warning',
  acked: 'bg-info',
  done: 'bg-success',
  rejected: 'bg-danger',
};

const STATUS_SELECT_CLASS: Record<TaskItem['status'], string> = {
  pending: 'border-warning-border bg-warning-bg text-warning-fg',
  acked: 'border-info-border bg-info-bg text-info-fg',
  done: 'border-success-border bg-success-bg text-success-fg',
  rejected: 'border-danger-border bg-danger-bg text-danger-fg',
};

const PRIORITY_TONE: Record<TaskItem['priority'], ChipTone> = {
  high: 'danger',
  medium: 'warning',
  low: 'neutral',
};

// `dueDate` is a bare calendar date, so both of these go through dateOnly —
// `new Date('2026-08-16')` is UTC midnight, which renders as Aug 15 and reads
// as overdue a day early for anyone west of Greenwich. See lib/dateOnly.ts.
const isOverdue = (iso: string): boolean => isBeforeToday(iso);
const formatDate = (iso: string): string => formatDayShort(iso);

function getInitials(name: string): string {
  return name.split(/\s+/).map(w => w[0] ?? '').join('').toUpperCase().slice(0, 2);
}

interface ItemRowProps {
  item: TaskItem;
  onUpdateItem?: (id: string, patch: Partial<TaskItem>) => void;
}

function ItemRow({ item, onUpdateItem }: ItemRowProps) {
  const [hovered, setHovered] = useState(false);
  const overdue = item.dueDate && item.status === 'pending' ? isOverdue(item.dueDate) : false;
  const isDone = item.status === 'done' || item.status === 'acked';

  return (
    <div
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      className={cn(
        'flex items-center gap-2 border-b border-border-subtle py-1.5',
        isDone ? 'opacity-65' : 'opacity-100',
      )}
    >
      {/* Priority dot */}
      <StatusDot
        title={`Priority: ${item.priority}`}
        color={toneVar(PRIORITY_TONE[item.priority])}
        size="sm"
        className="shrink-0"
      />

      {/* Status toggle */}
      <button
        type="button"
        title={`Status: ${item.status}${onUpdateItem ? ' — click to toggle done' : ''}`}
        onClick={() => {
          if (!onUpdateItem) return;
          const next: TaskItem['status'] = item.status === 'done' ? 'pending' : 'done';
          onUpdateItem(item.id, { status: next });
        }}
        className={cn(
          'flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full border-2 p-0',
          STATUS_RING_CLASS[item.status],
          isDone ? STATUS_FILL_CLASS[item.status] : 'bg-transparent',
          onUpdateItem ? 'cursor-pointer' : 'cursor-default',
        )}
      >
        {isDone && (
          <svg width="9" height="9" viewBox="0 0 10 10" fill="none">
            <polyline points="2,5 4,7.5 8,2.5" stroke="#fff" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        )}
      </button>

      {/* Text */}
      <span
        className={cn(
          'flex-1 text-[13px] leading-[1.4]',
          isDone ? 'text-text-tertiary line-through' : 'text-text-secondary',
        )}
      >
        {item.text || <span className="italic text-text-disabled">Untitled item</span>}
      </span>

      {/* Assignee */}
      {item.assignee && (
        <span
          title={item.assignee}
          className="flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-full bg-[#e0e7ff] text-[9px] font-bold text-[#4338ca]"
        >
          {getInitials(item.assignee)}
        </span>
      )}

      {/* Due date */}
      {item.dueDate && (
        <Chip
          tone={overdue ? 'danger' : 'neutral'}
          size="xs"
          className={cn('shrink-0 rounded-full border', overdue ? 'border-danger-border' : 'border-neutral-border')}
        >
          {overdue ? '⚠ ' : ''}{formatDate(item.dueDate)}
        </Chip>
      )}

      {/* Quick-update dropdown — visible on hover */}
      {onUpdateItem && hovered && (
        <select
          value={item.status}
          onChange={(e) => onUpdateItem(item.id, { status: e.target.value as TaskItem['status'] })}
          onClick={(e) => e.stopPropagation()}
          className={cn(
            'shrink-0 cursor-pointer rounded-md border px-1 py-px font-[inherit] text-[10px] font-semibold outline-none',
            STATUS_SELECT_CLASS[item.status],
          )}
        >
          <option value="pending">pending</option>
          <option value="acked">acked</option>
          <option value="done">done</option>
          <option value="rejected">rejected</option>
        </select>
      )}
    </div>
  );
}

export default function TasksReaderRenderer({ section, onUpdateItem, onNavigateToEditor }: SectionRendererProps) {
  const items = section.items;

  if (items.length === 0) {
    return (
      <div className="py-1 text-[13px] italic text-text-tertiary">
        No items.
      </div>
    );
  }

  const pending  = items.filter(i => i.status === 'pending');
  const done     = items.filter(i => i.status === 'done' || i.status === 'acked');
  const rejected = items.filter(i => i.status === 'rejected');

  return (
    <div>
      {pending.length > 0 && (
        <div className="mb-1">
          {pending.map(item => (
            <ItemRow key={item.id} item={item} onUpdateItem={onUpdateItem} />
          ))}
        </div>
      )}
      {done.length > 0 && (
        <div className="mb-1">
          {done.map(item => (
            <ItemRow key={item.id} item={item} onUpdateItem={onUpdateItem} />
          ))}
        </div>
      )}
      {rejected.length > 0 && (
        <div>
          {rejected.map(item => (
            <ItemRow key={item.id} item={item} onUpdateItem={onUpdateItem} />
          ))}
        </div>
      )}

      {onNavigateToEditor && (
        <button
          type="button"
          onClick={() => onNavigateToEditor(section.id)}
          className="mt-1.5 cursor-pointer border-none bg-transparent p-0 font-[inherit] text-xs text-info"
        >
          Edit in editor →
        </button>
      )}
    </div>
  );
}
