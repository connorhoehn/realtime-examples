// frontend/src/components/doc-editor/TaskItemRow.tsx
//
// A single task item row with checkbox, text input, and metadata badges.
//
// Styling: `Checkbox` (done toggle — a plain checkbox here, unlike the
// round ring-plus-hover-select control in TasksReaderRenderer, so it fits),
// `Chip` (due-date / category badges), `StatusDot` (priority dot), `Avatar`
// (assignee initials circles), `Input` (text + assignee search fields),
// `Select variant="pill"` (status / priority pickers), `IconButton`
// (remove), `Inline` (row/picker layout) from ui-components — no inline
// `style={{...}}`.
//
// The two pickers were bare selects with `appearance-none rounded-full`, a
// hand-written `border-*-border bg-*-bg text-*-fg` triple per state, and a
// background-image data-URI chevron (the last inline style in the file).
// `Select variant="pill" tone` (2.352.0) is that shape as a real select,
// with the chevron drawn as a positioned SVG the tone system can colour.
//
// The assignee circles used to pass `title=""` to suppress the avatar's own
// tooltip under the button's — which is not the same as rendering no `title`
// at all — and the pale-fill badge kept white initials that failed contrast.
// `showTitle={false}` and `autoContrast` (2.352.0) settle both.

import { useState, useRef, useEffect, useCallback } from 'react';
import type { TaskItem } from '../../types/document';
import { DEV_USERS, findUserByName, toAuthSubject } from '../../data/userDirectory';
import type { DirectoryUser } from '../../data/userDirectory';
import { formatDayShort, isBeforeToday } from '../../lib/dateOnly';
import {
  Avatar,
  Button,
  Checkbox,
  Chip,
  IconButton,
  Input,
  Inline,
  Select,
  StatusDot,
  TrashIcon,
  toneVar,
  type ChipTone,
} from '@connorhoehn/ui-components/shared';
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export interface TaskItemRowProps {
  item: TaskItem;
  editable: boolean;
  onUpdate: (patch: Partial<TaskItem>) => void;
  onRemove: () => void;
  /** When true, auto-focus the text input on mount. */
  autoFocusText?: boolean;
  /** Called after auto-focus completes so parent can reset the flag. */
  onDidAutoFocus?: () => void;
}

const PRIORITY_TONE: Record<TaskItem['priority'], ChipTone> = {
  high: 'danger',
  medium: 'warning',
  low: 'neutral',
};

const STATUS_TONE: Record<TaskItem['status'], ChipTone> = {
  pending: 'warning',
  acked: 'info',
  done: 'success',
  rejected: 'danger',
};

const PRIORITY_OPTIONS = [
  { value: 'low', label: 'low' },
  { value: 'medium', label: 'medium' },
  { value: 'high', label: 'high' },
];

const STATUS_OPTIONS = [
  { value: 'pending', label: 'pending' },
  { value: 'acked', label: 'acked' },
  { value: 'done', label: 'done' },
  { value: 'rejected', label: 'rejected' },
];

const CATEGORY_TONE: Record<string, ChipTone> = {
  start: 'success',
  stop: 'danger',
  continue: 'info',
};

/**
 * Format a due date as a short label like "Apr 15".
 *
 * Via dateOnly, because `dueDate` is a bare calendar date and `new Date()`
 * would anchor it at UTC midnight — one day early in every western zone.
 */
const formatDueDate = (iso: string): string => formatDayShort(iso);

/** True when the due day is already past. A task due *today* is not overdue. */
const isOverdue = (iso: string): boolean => isBeforeToday(iso);

export default function TaskItemRow({ item, editable, onUpdate, onRemove, autoFocusText, onDidAutoFocus }: TaskItemRowProps) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const [filterText, setFilterText] = useState('');
  const [highlightIdx, setHighlightIdx] = useState(0);
  const pickerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const textInputRef = useRef<HTMLInputElement>(null);

  const toggleStatus = () => {
    const next = item.status === 'done' ? 'pending' : 'done';
    onUpdate({ status: next });
  };

  const getInitials = (name: string) => {
    return name
      .split(/\s+/)
      .map(w => w[0])
      .join('')
      .toUpperCase()
      .slice(0, 2);
  };

  // Resolve the current assignee to a directory user (for color).
  // By id first: the id is the identity, the name is only what we call them,
  // and two people can share a display name. Name matching stays as the
  // fallback for rows written before the row carried an id at all.
  const assigneeUser: DirectoryUser | undefined = item.assigneeId
    ? DEV_USERS.find(u => toAuthSubject(u.userId) === item.assigneeId)
    : item.assignee
      ? DEV_USERS.find(u => u.displayName === item.assignee)
      : undefined;

  // Filtered user list based on typed text
  const filteredUsers = filterText.trim()
    ? findUserByName(filterText)
    : DEV_USERS;

  const openPicker = useCallback(() => {
    if (!editable) return;
    setFilterText('');
    setHighlightIdx(0);
    setPickerOpen(true);
  }, [editable]);

  const closePicker = useCallback(() => {
    setPickerOpen(false);
    setFilterText('');
    setHighlightIdx(0);
  }, []);

  // Assignment writes BOTH halves, and it has to.
  //
  // `assignee` is the label the badge renders. `assigneeId` is the identity
  // `GET /api/items/mine` is keyed on — normalized into the auth-subject
  // namespace (`alice` → `dev-alice`), because the endpoint compares against
  // the caller's token `sub`, not against a directory id and never against a
  // name. Writing only the label is what made the cross-document task lane
  // structurally empty: every assignment in the product was invisible to the
  // one query that looks for it.
  const selectUser = useCallback((user: DirectoryUser) => {
    onUpdate({ assignee: user.displayName, assigneeId: toAuthSubject(user.userId) });
    closePicker();
  }, [onUpdate, closePicker]);

  // Clearing must clear both, or the item stays in the old assignee's inbox
  // while showing no badge to anyone.
  const clearAssignee = useCallback(() => {
    onUpdate({ assignee: '', assigneeId: '' });
    closePicker();
  }, [onUpdate, closePicker]);

  // Close on outside click
  useEffect(() => {
    if (!pickerOpen) return;
    const handleClick = (e: MouseEvent) => {
      if (pickerRef.current && !pickerRef.current.contains(e.target as Node)) {
        closePicker();
      }
    };
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, [pickerOpen, closePicker]);

  // Focus input when picker opens
  useEffect(() => {
    if (pickerOpen && inputRef.current) {
      inputRef.current.focus();
    }
  }, [pickerOpen]);

  // Reset highlight when filter changes
  useEffect(() => {
    setHighlightIdx(0);
  }, [filterText]);

  // Auto-focus the text input when this item is newly added
  useEffect(() => {
    if (autoFocusText && textInputRef.current) {
      textInputRef.current.focus();
      onDidAutoFocus?.();
    }
  }, [autoFocusText, onDidAutoFocus]);

  const handlePickerKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      closePicker();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlightIdx(i => Math.min(i + 1, filteredUsers.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlightIdx(i => Math.max(i - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (filteredUsers[highlightIdx]) {
        selectUser(filteredUsers[highlightIdx]);
      }
    }
  };

  const overdue = item.dueDate && item.status !== 'done' ? isOverdue(item.dueDate) : false;
  const isDone = item.status === 'done';

  return (
    <Inline align="center" gap="sm" className="border-b border-border-subtle py-1.5">
      {/* Priority dot indicator */}
      <StatusDot
        title={`Priority: ${item.priority}`}
        color={toneVar(PRIORITY_TONE[item.priority])}
        size="sm"
        className="shrink-0"
      />

      <Checkbox
        checked={isDone}
        onChange={toggleStatus}
        disabled={!editable}
      />

      <Input
        ref={textInputRef}
        data-testid={`task-text-${item.id}`}
        type="text"
        value={item.text}
        onChange={(e) => onUpdate({ text: e.target.value })}
        readOnly={!editable}
        size="sm"
        className={cn('flex-1 border-none bg-transparent shadow-none', isDone ? 'text-text-tertiary line-through' : 'text-text-primary')}
      />

      {/* Due date badge */}
      {item.dueDate && (
        <Chip
          tone={overdue ? 'danger' : 'neutral'}
          size="xs"
          title={item.dueDate}
          className="shrink-0"
        >
          {overdue ? '⚠ ' : ''}Due: {formatDueDate(item.dueDate)}
        </Chip>
      )}

      {/* Category badge (retro: start/stop/continue, etc.) */}
      {item.category && (
        <Chip tone={CATEGORY_TONE[item.category.toLowerCase()] ?? 'neutral'} size="xs" className="shrink-0 capitalize">
          {item.category}
        </Chip>
      )}

      {/* Assignee picker */}
      <div ref={pickerRef} className="relative">
        <Button
          type="button"
          variant="ghost"
          onClick={openPicker}
          title={item.assignee || 'Unassigned'}
          className={cn(
            'h-6 items-center justify-center whitespace-nowrap rounded-full text-[11px] font-semibold leading-[1.4]',
            item.assignee
              ? 'gap-1 bg-[#e0e7ff] px-2 text-[#4338ca]'
              : 'min-w-6 border border-dashed border-border text-text-tertiary',
          )}
        >
          {item.assignee ? (
            <>
              <Avatar
                name={item.assignee}
                initials={getInitials(item.assignee)}
                color={assigneeUser?.color ?? '#94a3b8'}
                size={18}
                autoContrast
                showTitle={false}
              />
              <span>{item.assignee.split(' ')[0]}</span>
            </>
          ) : (
            '+'
          )}
        </Button>

        {pickerOpen && (
          <div className="absolute left-0 top-full z-30 mt-1 min-w-[180px] max-h-[200px] overflow-y-auto rounded-lg border border-border bg-surface py-1 shadow-lg">
            <div className="px-2 py-1">
              <Input
                ref={inputRef}
                type="text"
                value={filterText}
                onChange={(e) => setFilterText(e.target.value)}
                onKeyDown={handlePickerKeyDown}
                placeholder="Search users..."
                size="sm"
              />
            </div>

            {/* Unassign option */}
            {item.assignee && (
              <Button
                type="button"
                variant="ghost"
                onClick={clearAssignee}
                fullWidth
                className="justify-start gap-2 px-2.5 py-1.5 text-left text-xs font-normal"
              >
                <span className="flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-full bg-[#cbd5e1] text-text-secondary">--</span>
                <span className="italic text-text-secondary">Unassigned</span>
              </Button>
            )}

            {filteredUsers.map((user, idx) => (
              <Button
                key={user.userId}
                type="button"
                variant="ghost"
                onClick={() => selectUser(user)}
                onMouseEnter={() => setHighlightIdx(idx)}
                fullWidth
                className={cn(
                  'justify-start gap-2 px-2.5 py-1.5 text-left text-xs font-normal text-text-primary',
                  idx === highlightIdx ? 'bg-surface-panel' : 'bg-transparent',
                )}
              >
                <Avatar name={user.displayName} initials={getInitials(user.displayName)} color={user.color} size={22} />
                <span>{user.displayName}</span>
              </Button>
            ))}

            {filteredUsers.length === 0 && (
              <div className="px-2.5 py-2 text-[11px] text-text-tertiary">
                No users found
              </div>
            )}
          </div>
        )}
      </div>

      <Select
        variant="pill"
        size="sm"
        tone={PRIORITY_TONE[item.priority]}
        value={item.priority}
        disabled={!editable}
        onChange={(e) => onUpdate({ priority: e.target.value as TaskItem['priority'] })}
        options={PRIORITY_OPTIONS}
        wrapperClassName="shrink-0"
        title={`Priority: ${item.priority}`}
      />

      <Select
        variant="pill"
        size="sm"
        tone={STATUS_TONE[item.status]}
        value={item.status}
        disabled={!editable}
        onChange={(e) => onUpdate({ status: e.target.value as TaskItem['status'] })}
        options={STATUS_OPTIONS}
        wrapperClassName="shrink-0"
        title={`Status: ${item.status}`}
      />

      {editable && (
        <IconButton
          aria-label="Remove task"
          title="Remove task"
          variant="danger"
          size="sm"
          icon={<TrashIcon />}
          onClick={onRemove}
        />
      )}
    </Inline>
  );
}
