// Editor-mode renderer for sectionType='decisions'.
//
// Styling: `StatusDot` (leading tone indicator) + `Input` (text field) +
// `Select` (variant="pill", the status picker — same tone-coloured capsule
// shape a hand-rolled `<select>` used to fake) + `Button` (variant="link",
// the × remove action — matching LinkBlockEditorRenderer's remove/add
// precedent, 000f9f8a) composites from ui-components, plus `toneVar` for
// the dynamic StatusDot color.
//
// `EmptyState` replaces the old plain "No decisions yet." line, matching
// DecisionsReaderRenderer's own empty state (69bfec2c).
//
// Behaviour, the approvalSync POST side-effect, and CRDT-bound editing via
// onAddItem/onUpdateItem/onRemoveItem are unchanged. No data-testid
// attributes to preserve (none existed before).

import { useRef, useEffect } from 'react';
import {
  Button,
  EmptyState,
  Input,
  Select,
  StatusDot,
  toneVar,
  type ChipTone,
} from '@connorhoehn/ui-components/shared';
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

const STATUS_OPTIONS = [
  { value: 'pending', label: 'Open' },
  { value: 'acked', label: 'Decided' },
  { value: 'rejected', label: 'Vetoed' },
];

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
        <Select
          variant="pill"
          tone={tone}
          size="sm"
          options={STATUS_OPTIONS}
          value={status}
          onChange={(e) => onUpdate({ status: e.target.value as TaskItem['status'] })}
          className="shrink-0"
        />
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
