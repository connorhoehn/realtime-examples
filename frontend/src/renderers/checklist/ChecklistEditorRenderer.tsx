// Editor-mode renderer for sectionType='checklist'.
//
// Styling: `Checkbox` (done toggle) + `Input` (text field) + `Button`
// (variant="link", the × remove action — matching LinkBlockEditorRenderer's
// remove/add precedent, 000f9f8a) composites from ui-components, plus
// Tailwind v4 token classes — no inline `style={{...}}`.
//
// The "N / M done" count row stays hand-written text, matching
// ChecklistReaderRenderer's own choice (395581bd) to keep its label row
// plain rather than reach for `ProgressBar`'s built-in label. Behaviour and
// CRDT-bound editing via onAddItem/onUpdateItem/onRemoveItem are unchanged.
// No data-testid attributes to preserve (none existed before).

import { useRef, useEffect } from 'react';
import { Button, Checkbox, Input } from '@connorhoehn/ui-components/shared';
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import type { SectionRendererProps } from '../types';
import type { TaskItem } from '../../types/document';
import { TiptapEditor } from '@connorhoehn/realtime-modules/adapters/tiptap';

function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

interface RowProps {
  item: TaskItem;
  editable: boolean;
  autoFocus?: boolean;
  onDidAutoFocus?: () => void;
  onUpdate: (patch: Partial<TaskItem>) => void;
  onRemove: () => void;
}

function ChecklistRow({ item, editable, autoFocus, onDidAutoFocus, onUpdate, onRemove }: RowProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const done = item.status === 'done';

  useEffect(() => {
    if (autoFocus && inputRef.current) {
      inputRef.current.focus();
      onDidAutoFocus?.();
    }
  }, [autoFocus, onDidAutoFocus]);

  return (
    <div className="flex items-center gap-2 border-b border-border-subtle py-1.5">
      <Checkbox
        checked={done}
        onChange={() => onUpdate({ status: done ? 'pending' : 'done' })}
        disabled={!editable}
        aria-label={item.text || 'Checklist item'}
        className="shrink-0 accent-success"
      />
      <Input
        ref={inputRef}
        type="text"
        value={item.text}
        onChange={(e) => onUpdate({ text: e.target.value })}
        readOnly={!editable}
        placeholder="Checklist item..."
        size="sm"
        className={cn(
          'flex-1 border-none bg-transparent shadow-none',
          done ? 'text-text-tertiary line-through' : 'text-text-primary',
        )}
      />
      {editable && (
        <Button
          type="button"
          variant="link"
          size="sm"
          onClick={onRemove}
          aria-label="Remove item"
          className="shrink-0 px-1.5 text-danger-fg hover:text-danger-fg"
        >
          ×
        </Button>
      )}
    </div>
  );
}

export default function ChecklistEditorRenderer({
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

  const total = section.items.length;
  const doneCount = section.items.filter(i => i.status === 'done').length;

  return (
    <div>
      {fragment && ydoc && (
        <TiptapEditor
          fragment={fragment}
          ydoc={ydoc}
          provider={provider ?? null}
          user={user ?? { name: 'Anonymous', color: '#6b7280' }}
          editable={editable}
          placeholder={section.placeholder ?? 'Add notes or context...'}
          sectionId={section.id}
          onUpdateCursorInfo={onUpdateCursorInfo}
        />
      )}

      {total > 0 && (
        <div className="mb-1.5 text-[11px] font-semibold text-text-secondary">
          {doneCount} / {total} done
        </div>
      )}

      <div>
        {section.items.map((item, idx) => {
          const isLast = idx === section.items.length - 1;
          const shouldFocus = focusLastRef.current && isLast;
          return (
            <ChecklistRow
              key={item.id}
              item={item}
              editable={editable}
              autoFocus={shouldFocus}
              onDidAutoFocus={shouldFocus ? () => { focusLastRef.current = false; } : undefined}
              onUpdate={(patch) => onUpdateItem?.(item.id, patch)}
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
          + Add item
        </Button>
      )}
    </div>
  );
}
