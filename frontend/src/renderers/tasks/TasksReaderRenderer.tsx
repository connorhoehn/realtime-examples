// frontend/src/renderers/tasks/TasksReaderRenderer.tsx
//
// Reader-mode renderer for sectionType='tasks'.
// Compact status-grouped list for individual section cards.
// Supports inline status updates when onUpdateItem is provided.
//
// Styling: `Checkbox shape="round"` (status toggle), `Avatar` (assignee
// initials), `Chip` (due-date badge) + `StatusDot` (priority dot) composites
// from ui-components, plus `toneVar` for the one dynamic color the StatusDot
// needs, Tailwind v4 token classes everywhere else — no inline `style={{...}}`.
//
// Both of the things this file previously had to hand-roll shipped in
// 2.352.0:
//  - The status toggle was a `<button>` painting a round tone-colored ring
//    that fills solid and ticks when done, because `Checkbox` only had the
//    square `accent-primary` box. `shape="round"` + `tone` is that control,
//    and it is a real `<input type="checkbox">` underneath, so focus,
//    space-to-toggle and form semantics come back — all four of which the
//    `<button>` had lost.
//  - The assignee badge was a bare span because `Avatar` always painted
//    white initials, which fail contrast on this badge's pale indigo tint.
//    `autoContrast` picks the foreground from the fill's luminance.

import { useState } from 'react';
import type { TaskItem } from '../../types/document';
import type { SectionRendererProps } from '../types';
import { formatDayShort, isBeforeToday } from '../../lib/dateOnly';
import { Avatar, Checkbox, Chip, StatusDot, toneVar, type ChipTone } from '@connorhoehn/ui-components';
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

// ---------------------------------------------------------------------------
// Tone maps
// ---------------------------------------------------------------------------

const STATUS_TONE: Record<TaskItem['status'], ChipTone> = {
  pending: 'warning',
  acked: 'info',
  done: 'success',
  rejected: 'danger',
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
      <span title={`Status: ${item.status}${onUpdateItem ? ' — click to toggle done' : ''}`} className="flex shrink-0">
        <Checkbox
          shape="round"
          tone={STATUS_TONE[item.status]}
          checked={isDone}
          aria-label={`Status: ${item.status}`}
          onChange={() => {
            if (!onUpdateItem) return;
            const next: TaskItem['status'] = item.status === 'done' ? 'pending' : 'done';
            onUpdateItem(item.id, { status: next });
          }}
        />
      </span>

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
        <Avatar
          name={item.assignee}
          initials={getInitials(item.assignee)}
          color="#e0e7ff"
          size={22}
          autoContrast
          className="shrink-0"
        />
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
