// frontend/src/components/pipelines/canvas/QuickInsertPopover.tsx
//
// Quick-insert palette per PIPELINES_PLAN.md §18.4.3 / §18.11 — appears when
// the user double-clicks blank canvas. Presents a small searchable list of
// node types; Enter inserts the top (highlighted) match at the captured flow
// position, Escape / outside-click closes without inserting.
//
// The shape matches the app's existing popovers (`DocumentHeader.tsx`'s
// overflow menu, `IconPicker.tsx`'s emoji popover): white surface, 1px border,
// 8px radius, soft shadow, 260px wide. The node metadata (icon + description)
// mirrors `NodePalette.tsx` so both entry points stay visually consistent.
//
// The panel is `InlineMenu` (its own Escape + outside-click handling covers
// dismissal — no bespoke listener needed here) anchored at an arbitrary
// screen point via the `--pos-left`/`--pos-top` custom-property pattern
// `CanvasCommentComposer.tsx` uses for its margin affordance: a zero-size
// `position: fixed` div at the captured coordinates, with `InlineMenu`
// positioned off of it.

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from 'react';
import {
  Button,
  Inline,
  InlineMenu,
  InlinePlaceholder,
  SearchInput,
  Stack,
} from '@connorhoehn/ui-components/shared';
import type { NodeType } from '../../../types/pipeline';

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

export interface QuickInsertPopoverProps {
  /** Screen coordinates where the popover anchors. */
  anchor: { x: number; y: number } | null;
  /** Flow-space position where the new node will be placed. */
  flowPosition: { x: number; y: number } | null;
  /** Types to hide (e.g. ['trigger'] if one is already placed). */
  disabledTypes?: NodeType[];
  onClose: () => void;
  onInsert: (type: NodeType, position: { x: number; y: number }) => void;
}

// ---------------------------------------------------------------------------
// Node catalog — kept in the same order / with the same copy as NodePalette
// so both entry points (drag-from-palette + quick-insert) feel unified.
// ---------------------------------------------------------------------------

interface QuickInsertItem {
  type: NodeType;
  icon: string;
  name: string;
  description: string;
}

const ITEMS: QuickInsertItem[] = [
  { type: 'trigger',   icon: '⚡', name: 'Trigger',   description: 'Starts the pipeline' },
  { type: 'llm',       icon: '🧠', name: 'LLM',       description: 'Call an LLM model' },
  { type: 'agent',     icon: '🤖', name: 'Agent',     description: 'Run a Claude agent loop — multi-turn, tool use' },
  { type: 'transform', icon: '🔧', name: 'Transform', description: 'Reshape the context' },
  { type: 'condition', icon: '🔀', name: 'Condition', description: 'Branch on an expression' },
  { type: 'fork',      icon: '🍴', name: 'Fork',      description: 'Split into parallel branches' },
  { type: 'join',      icon: '🔗', name: 'Join',      description: 'Combine parallel branches' },
  { type: 'action',    icon: '🎯', name: 'Action',    description: 'Produce a side effect' },
  { type: 'approval',  icon: '✅', name: 'Approval',  description: 'Wait for a human decision' },
  { type: 'image:vision-analyze', icon: '📷', name: 'Vision', description: 'Analyze an image with a multimodal LLM' },
];

function matches(item: QuickInsertItem, query: string): boolean {
  if (!query) return true;
  const q = query.toLowerCase();
  return (
    item.type.toLowerCase().includes(q) ||
    item.name.toLowerCase().includes(q) ||
    item.description.toLowerCase().includes(q)
  );
}

const POPOVER_WIDTH_CLASS = 'w-[260px]';

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export default function QuickInsertPopover({
  anchor,
  flowPosition,
  disabledTypes = [],
  onClose,
  onInsert,
}: QuickInsertPopoverProps) {
  const [query, setQuery] = useState('');
  const [highlightIdx, setHighlightIdx] = useState(0);
  // Wraps the search field + list. Used only to reach the rendered `<input>`
  // for the deferred focus below — `SearchInput` doesn't forward a ref.
  const panelRef = useRef<HTMLDivElement | null>(null);

  const disabledSet = useMemo(() => new Set(disabledTypes), [disabledTypes]);

  const filtered = useMemo(
    () => ITEMS.filter((item) => !disabledSet.has(item.type) && matches(item, query)),
    [disabledSet, query],
  );

  // Reset highlight whenever the filter result set changes so the top row is
  // always the Enter target; clamp if the previous index is now out of range.
  useEffect(() => {
    setHighlightIdx((idx) => (idx >= filtered.length ? 0 : idx));
  }, [filtered.length]);

  // Auto-focus the search input when the popover opens.
  useEffect(() => {
    if (anchor) {
      // Defer focus to the next tick to avoid fighting React Flow's own
      // focus handling on the dblclick gesture.
      const t = setTimeout(() => panelRef.current?.querySelector('input')?.focus(), 0);
      return () => clearTimeout(t);
    }
    return undefined;
  }, [anchor]);

  if (!anchor) return null;

  const commit = (idx: number) => {
    const item = filtered[idx];
    if (!item || !flowPosition) return;
    onInsert(item.type, flowPosition);
    onClose();
  };

  // Arrow-key nav + Enter-to-commit only — Escape is handled by `InlineMenu`
  // itself (it listens on `window`), so a second handler here would double-
  // fire `onClose`.
  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (filtered.length === 0) return;
      setHighlightIdx((idx) => (idx + 1) % filtered.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (filtered.length === 0) return;
      setHighlightIdx((idx) => (idx - 1 + filtered.length) % filtered.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      commit(highlightIdx);
    }
  };

  return (
    <div
      className="fixed left-[var(--pos-left)] top-[var(--pos-top)] z-50"
      style={{ '--pos-left': `${anchor.x}px`, '--pos-top': `${anchor.y}px` } as CSSProperties}
    >
      <InlineMenu
        open
        onClose={onClose}
        role="dialog"
        aria-label="Quick insert node"
        className={`${POPOVER_WIDTH_CLASS} p-0`}
        data-testid="quick-insert-popover"
      >
        <Stack ref={panelRef} gap="none" onKeyDown={handleKeyDown}>
          <div className="border-b border-border p-2">
            <SearchInput
              value={query}
              onChange={setQuery}
              placeholder="Search nodes…"
              className="w-full"
              aria-label="Search node types"
              data-testid="quick-insert-search"
            />
          </div>
          <div className="max-h-[260px] overflow-y-auto py-1" role="listbox">
            {filtered.length === 0 ? (
              <InlinePlaceholder size="xs" className="px-3 py-3">
                No nodes match &quot;{query}&quot;
              </InlinePlaceholder>
            ) : (
              filtered.map((item, idx) => {
                const highlighted = idx === highlightIdx;
                return (
                  <Button
                    key={item.type}
                    type="button"
                    variant="ghost"
                    fullWidth
                    role="option"
                    aria-selected={highlighted}
                    onMouseEnter={() => setHighlightIdx(idx)}
                    onMouseDown={(e) => {
                      // Use mousedown (not click) so the outside-mousedown
                      // handler does not fire before the row's own handler —
                      // committing synchronously on mousedown avoids that race.
                      e.preventDefault();
                      commit(idx);
                    }}
                    className={`justify-start gap-2.5 rounded-md px-2.5 py-1.5 text-left ${highlighted ? 'bg-surface-hover' : ''}`}
                    data-node-type={item.type}
                    data-testid={`quick-insert-row-${item.type}`}
                  >
                    <Inline gap="sm" align="center" className="min-w-0 flex-1">
                      <span className="w-[22px] shrink-0 text-center text-lg leading-none" aria-hidden>
                        {item.icon}
                      </span>
                      <Stack gap="none" className="min-w-0 flex-1 items-start">
                        <span className="text-[13px] font-semibold text-text-primary">{item.name}</span>
                        <span className="truncate text-[11px] text-text-secondary">{item.description}</span>
                      </Stack>
                    </Inline>
                  </Button>
                );
              })
            )}
          </div>
        </Stack>
      </InlineMenu>
    </div>
  );
}
