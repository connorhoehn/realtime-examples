// Editor-mode renderer for sectionType='decisions'.
//
// Styling: `StatusDot` (leading tone indicator) + `Input` (text field) +
// `Button` (variant="link", the × remove action — matching
// LinkBlockEditorRenderer's remove/add precedent, 000f9f8a) composites
// from ui-components, plus `toneVar` for the dynamic StatusDot color and
// Tailwind v4 token classes for the status `<select>` pill — no inline
// `style={{...}}` except the select's arrow background-image, which stays
// a literal `style` the same way TaskItemRow's `SELECT_ARROW_STYLE` does
// (729e68a8): a custom appearance-none arrow icon has no token/utility
// equivalent, so that one declaration is precedent, not a regression.
//
// `EmptyState` replaces the old plain "No decisions yet." line, matching
// DecisionsReaderRenderer's own empty state (69bfec2c).
//
// Behaviour, the approvalSync POST side-effect, and CRDT-bound editing via
// onAddItem/onUpdateItem/onRemoveItem are unchanged. No data-testid
// attributes to preserve (none existed before).

import { useRef, useEffect } from 'react';
import { Button, EmptyState, Input, StatusDot, toneVar, type ChipTone } from '@connorhoehn/ui-components';
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import type { SectionRendererProps } from '../types';
import type { TaskItem } from '../../types/document';
import { TiptapEditor } from '@connorhoehn/realtime-modules/adapters/tiptap';
import { postApproval, mapStatusToDecision } from './approvalSync';

function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

type DecisionStatus = TaskItem['status'];

const STATUS_TONE: Record<DecisionStatus, ChipTone> = {
  pending: 'warning',
  acked: 'success',
  done: 'success',
  rejected: 'danger',
};

const STATUS_LABEL: Record<DecisionStatus, string> = {
  pending: 'Open',
  acked: 'Decided',
  done: 'Decided',
  rejected: 'Vetoed',
};

const STATUS_SELECT_CLASS: Record<DecisionStatus, string> = {
  pending: 'border-warning-border bg-warning-bg text-warning-fg',
  acked: 'border-success-border bg-success-bg text-success-fg',
  done: 'border-success-border bg-success-bg text-success-fg',
  rejected: 'border-danger-border bg-danger-bg text-danger-fg',
};

const SELECT_ARROW_STYLE = {
  backgroundImage:
    'url("data:image/svg+xml,%3Csvg width=\'8\' height=\'5\' viewBox=\'0 0 8 5\' xmlns=\'http://www.w3.org/2000/svg\'%3E%3Cpath d=\'M0 0l4 5 4-5z\' fill=\'currentColor\'/%3E%3C/svg%3E")',
} as const;

interface RowProps {
  item: TaskItem;
  editable: boolean;
  autoFocus?: boolean;
  onDidAutoFocus?: () => void;
  onUpdate: (patch: Partial<TaskItem>) => void;
  onRemove: () => void;
}

function DecisionRow({ item, editable, autoFocus, onDidAutoFocus, onUpdate, onRemove }: RowProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const status = item.status === 'done' ? 'acked' : item.status;
  const tone = STATUS_TONE[status] ?? STATUS_TONE.pending;
  const isRejected = status === 'rejected';

  useEffect(() => {
    if (autoFocus && inputRef.current) {
      inputRef.current.focus();
      onDidAutoFocus?.();
    }
  }, [autoFocus, onDidAutoFocus]);

  return (
    <div className="flex items-center gap-2 border-b border-border-subtle py-1.5">
      <StatusDot
        title={STATUS_LABEL[status]}
        color={toneVar(tone)}
        size="sm"
        className="shrink-0"
      />

      <Input
        ref={inputRef}
        type="text"
        value={item.text}
        onChange={(e) => onUpdate({ text: e.target.value })}
        readOnly={!editable}
        placeholder="Describe the decision..."
        size="sm"
        className={cn(
          'flex-1 border-none bg-transparent shadow-none',
          isRejected ? 'text-text-tertiary line-through' : 'text-text-primary',
        )}
      />

      {editable && (
        <select
          value={status}
          onChange={(e) => onUpdate({ status: e.target.value as TaskItem['status'] })}
          style={SELECT_ARROW_STYLE}
          className={cn(
            'h-6 shrink-0 cursor-pointer appearance-none rounded-full border bg-[length:8px_5px] bg-[right_5px_center] bg-no-repeat pl-2 pr-4 text-[11px] font-semibold leading-[1.4] outline-none',
            STATUS_SELECT_CLASS[status],
          )}
        >
          <option value="pending">Open</option>
          <option value="acked">Decided</option>
          <option value="rejected">Vetoed</option>
        </select>
      )}

      {editable && (
        <Button
          type="button"
          variant="link"
          size="sm"
          onClick={onRemove}
          aria-label="Remove decision"
          className="shrink-0 px-1.5 text-danger-fg hover:text-danger-fg"
        >
          ×
        </Button>
      )}
    </div>
  );
}

export default function DecisionsEditorRenderer({
  section,
  fragment,
  ydoc,
  provider,
  user,
  editable,
  onAddItem,
  onUpdateItem,
  onRemoveItem,
  onUpdateCursorInfo,
}: SectionRendererProps) {
  const focusLastRef = useRef(false);

  const handleAdd = () => {
    onAddItem?.({ text: '', status: 'pending', assignee: '', ackedBy: '', ackedAt: '', priority: 'medium', notes: '' });
    focusLastRef.current = true;
  };

  return (
    <div>
      {fragment && ydoc && (
        <TiptapEditor
          fragment={fragment}
          ydoc={ydoc}
          provider={provider ?? null}
          user={user ?? { name: 'Anonymous', color: '#6b7280' }}
          editable={editable}
          placeholder={section.placeholder ?? 'Add context or background...'}
          sectionId={section.id}
          onUpdateCursorInfo={onUpdateCursorInfo}
        />
      )}

      {section.items.length === 0 && !editable && (
        <EmptyState size="sm" title="No decisions yet." />
      )}

      <div>
        {section.items.map((item, idx) => {
          const isLast = idx === section.items.length - 1;
          const shouldFocus = focusLastRef.current && isLast;
          return (
            <DecisionRow
              key={item.id}
              item={item}
              editable={editable}
              autoFocus={shouldFocus}
              onDidAutoFocus={shouldFocus ? () => { focusLastRef.current = false; } : undefined}
              onUpdate={(patch) => {
                const prevStatus = item.status;
                onUpdateItem?.(item.id, patch);
                // Phase 51 / hub#80 — mirror terminal status transitions
                // to the server-side approval log (POST /api/approvals).
                // Best-effort; CRDT update above stays source of truth.
                if (patch.status && patch.status !== prevStatus) {
                  const decision = mapStatusToDecision(patch.status);
                  if (decision) {
                    void postApproval({
                      sectionId: section.id,
                      decision,
                      reviewerName: user?.name,
                    });
                  }
                }
              }}
              onRemove={() => onRemoveItem?.(item.id)}
            />
          );
        })}
      </div>

      {editable && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={handleAdd}
          className="mt-2 border border-dashed border-border-emphasis text-text-secondary"
        >
          + Add decision
        </Button>
      )}
    </div>
  );
}
