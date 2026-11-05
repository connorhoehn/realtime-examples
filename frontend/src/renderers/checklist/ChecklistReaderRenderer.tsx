// frontend/src/renderers/checklist/ChecklistReaderRenderer.tsx
//
// Read-mode renderer for checklist documents: optional rich-text intro,
// a completion bar, and the item list with reader-side checkboxes.
//
// Styling: `Checkbox`, `ProgressBar` and `EmptyState` composites from
// ui-components, Tailwind v4 token classes everywhere else — no inline
// `style={{...}}`, matching the ReaderSectionCard migration pattern
// (3bce8b72).
//
// Both of the reasons this file used to hand-write things closed in 2.352.0:
//   - The done-count / percent row was written out because the percentage
//     turns green only once every item is done, and `ProgressBar` painted
//     its readout in one neutral tone at every value. `completeTone` now
//     switches the fill AND the readout at 100%, and `valueLabel` carries
//     the percentage, so the bar renders its own label row.
//   - "No items." was a plain italic line because `EmptyState`'s smallest
//     size still reserved a block height and a glyph, which would have
//     pushed this compact section down the page. `density="compact"` is
//     that single quiet line.

import type { SectionRendererProps } from '../types';
import type { TaskItem } from '../../types/document';
import { TiptapEditor } from '@connorhoehn/realtime-modules/adapters/tiptap';
import {
  Button,
  Checkbox,
  EmptyState,
  ProgressBar,
  Inline,
} from '@connorhoehn/ui-components/shared';
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export default function ChecklistReaderRenderer({
  section,
  fragment,
  ydoc,
  provider,
  onUpdateItem,
  onNavigateToEditor,
}: SectionRendererProps) {
  const items = section.items;
  const total = items.length;
  const doneCount = items.filter(i => i.status === 'done').length;
  const pct = total > 0 ? Math.round((doneCount / total) * 100) : 0;

  return (
    <div>
      {fragment && ydoc && (
        <div className="mb-2.5">
          <TiptapEditor
            fragment={fragment}
            ydoc={ydoc}
            provider={provider ?? null}
            user={{ name: '', color: 'var(--color-text-secondary, #6b7280)' }}
            editable={false}
            sectionId={section.id}
          />
        </div>
      )}

      {total > 0 && (
        <ProgressBar
          value={doneCount}
          max={total}
          size="sm"
          color="var(--color-info)"
          completeTone="success"
          label={`${doneCount} / ${total} done`}
          valueLabel={`${pct}%`}
          labelClassName="text-[11px] font-semibold text-text-secondary"
          className="mb-2.5"
          aria-label="Checklist progress"
        />
      )}

      {total === 0 ? (
        <EmptyState title="No items." density="compact" />
      ) : (
        <div>
          {items.map((item: TaskItem) => {
            const done = item.status === 'done';
            return (
              <Inline
                key={item.id}
                gap="sm"
                align="center"
                wrap={false}
                className="py-[5px] border-b border-border-subtle"
              >
                <Checkbox
                  checked={done}
                  onChange={() => onUpdateItem?.(item.id, { status: done ? 'pending' : 'done' })}
                  disabled={!onUpdateItem}
                  aria-label={item.text || 'Untitled'}
                  className="accent-success shrink-0"
                />
                <span className={cn(
                  'text-[13px] flex-1 leading-[1.4]',
                  done ? 'text-text-tertiary line-through' : 'text-text-primary',
                )}>
                  {item.text || <span className="text-text-disabled italic">Untitled</span>}
                </span>
              </Inline>
            );
          })}
        </div>
      )}

      {onNavigateToEditor && (
        <Button
          type="button"
          variant="link"
          onClick={() => onNavigateToEditor(section.id)}
          className="mt-2 h-auto p-0 text-xs text-info-fg"
        >
          Edit in editor →
        </Button>
      )}
    </div>
  );
}
