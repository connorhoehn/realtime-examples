// frontend/src/components/pipelines/canvas/NodePalette.tsx
//
// Left-rail palette per PIPELINES_PLAN.md §18.4.2. Categorized, searchable
// list of node types. Drag handoff uses the `application/reactflow` mime key
// so the canvas's onDrop can read back `{ nodeType }`.
//
// Selection-driven state is NOT read here (per §13.5 re-render discipline)
// — the palette stays stable across selection changes. `disabledTypes`
// covers cases like Trigger-already-placed.
import { useMemo, useState } from 'react';
import type { CSSProperties, DragEvent } from 'react';
import type { NodeType } from '../../../types/pipeline';

export interface NodePaletteProps {
  /** Types that already exist once and cannot be added again (e.g. Trigger). */
  disabledTypes?: NodeType[];
}

interface PaletteItem {
  type: NodeType;
  icon: string;
  name: string;
  description: string;
}

interface PaletteCategory {
  name: string;
  items: PaletteItem[];
}

// Per §18.4.2 — fixed grouping. Single source of truth for emoji + copy.
const CATEGORIES: PaletteCategory[] = [
  {
    name: 'Triggers',
    items: [
      { type: 'trigger', icon: '⚡', name: 'Trigger', description: 'Starts the pipeline' },
    ],
  },
  {
    name: 'Flow',
    items: [
      { type: 'condition', icon: '🔀', name: 'Condition', description: 'Branch on an expression' },
      { type: 'fork', icon: '🍴', name: 'Fork', description: 'Split into parallel branches' },
      { type: 'join', icon: '🔗', name: 'Join', description: 'Combine parallel branches' },
      { type: 'scatter', icon: '⑂', name: 'Scatter', description: 'Fan out over an array — one arm per item' },
      { type: 'approval', icon: '✅', name: 'Approval', description: 'Wait for a human decision' },
    ],
  },
  {
    name: 'LLM',
    items: [
      { type: 'llm', icon: '🧠', name: 'LLM', description: 'Call an LLM model' },
      { type: 'image:vision-analyze', icon: '📷', name: 'Vision', description: 'Analyze an image with a multimodal LLM' },
      { type: 'image:vision-classify', icon: '🏷', name: 'Vision Classify', description: 'Classify image into a label set' },
      { type: 'image:vision-describe', icon: '💬', name: 'Vision Describe', description: 'Generate a natural-language caption of an image' },
      { type: 'image:vision-tag', icon: '🔖', name: 'Vision Tag', description: 'Extract ranked tags from an image' },
      { type: 'image:vision-extract-text', icon: '📝', name: 'Vision Extract Text', description: 'OCR / text extraction from an image' },
    ],
  },
  {
    name: 'Image Transforms',
    items: [
      { type: 'image:crop', icon: '✂', name: 'Crop', description: 'Crop a region from an image using a bbox' },
      { type: 'image:resize', icon: '⤢', name: 'Resize', description: 'Resize an image to target dimensions' },
      { type: 'image:transform', icon: '↻', name: 'Transform', description: 'Rotate, flip or flop an image' },
      { type: 'image:format-convert', icon: '⇌', name: 'Format Convert', description: 'Convert image to JPEG, PNG, WebP or AVIF' },
      { type: 'image:sharpen', icon: '◈', name: 'Sharpen', description: 'Apply unsharp-mask sharpening' },
      { type: 'image:watermark', icon: '⊕', name: 'Watermark', description: 'Composite an overlay image onto the source' },
      { type: 'image:adjust-bw', icon: '◐', name: 'Adjust B/W', description: 'Convert image to black and white' },
      { type: 'image:adjust-layer', icon: '𝍩', name: 'Adjust Layers', description: 'Apply stacked colour/filter adjustments' },
    ],
  },
  {
    name: 'Image Generation',
    items: [
      { type: 'image:generate', icon: '✦', name: 'Generate', description: 'Generate an image from a text prompt via Bedrock' },
      { type: 'image:variation', icon: '⊞', name: 'Variation', description: 'Generate variations of a source image via Nova Canvas' },
      { type: 'image:edit-prompt', icon: '✎', name: 'Edit Prompt', description: 'Inpaint or outpaint a region via Nova Canvas' },
    ],
  },
  {
    name: 'Outputs',
    items: [
      { type: 'image:save', icon: '⬇', name: 'Save Image', description: 'Write produced image to artifact store' },
      { type: 'action', icon: '🎯', name: 'Action', description: 'Produce a side effect' },
    ],
  },
  {
    name: 'Data',
    items: [
      { type: 'transform', icon: '🔧', name: 'Transform', description: 'Reshape the context' },
    ],
  },
  {
    name: 'Sources',
    items: [
      { type: 'image-source', icon: '🖼', name: 'Image Source', description: 'Inject an image into the pipeline context' },
    ],
  },
];

/**
 * Flat ordered list of palette items in the same order they appear in the
 * sidebar. The 1-9 keyboard shortcut maps `digit (key - 1)` → this array.
 * Exported so PipelineCanvas can import it without re-flattening categories.
 */
export const PALETTE_ITEMS: ReadonlyArray<{ type: NodeType; name: string }> =
  CATEGORIES.flatMap((c) => c.items.map((i) => ({ type: i.type, name: i.name })));

const containerStyle: CSSProperties = {
  width: 220,
  flexShrink: 0,
  height: '100%',
  borderRight: '1px solid #e2e8f0',
  background: '#ffffff',
  display: 'flex',
  flexDirection: 'column',
};

const searchWrapStyle: CSSProperties = {
  padding: '10px 12px',
  borderBottom: '1px solid #e2e8f0',
  flexShrink: 0,
};

const searchStyle: CSSProperties = {
  width: '100%',
  boxSizing: 'border-box',
  border: '1px solid #d1d5db',
  borderRadius: 6,
  padding: '6px 10px',
  fontSize: 13,
  fontFamily: 'inherit',
  background: '#f9fafb',
  color: '#0f172a',
  outline: 'none',
};

const scrollStyle: CSSProperties = {
  flex: 1,
  overflowY: 'auto',
  padding: '8px 0',
};

const categoryLabelStyle: CSSProperties = {
  padding: '8px 14px 4px',
  fontSize: 10,
  fontWeight: 700,
  letterSpacing: 0.6,
  textTransform: 'uppercase',
  color: '#94a3b8',
  fontFamily: 'inherit',
};

const cardBaseStyle: CSSProperties = {
  height: 44,
  boxSizing: 'border-box',
  margin: '2px 8px',
  padding: '6px 10px',
  display: 'flex',
  alignItems: 'center',
  gap: 10,
  borderRadius: 6,
  background: 'transparent',
  border: '1px solid transparent',
  fontFamily: 'inherit',
};

const footerStyle: CSSProperties = {
  padding: '8px 12px',
  borderTop: '1px solid #e2e8f0',
  fontSize: 10,
  color: '#94a3b8',
  fontFamily: 'inherit',
  flexShrink: 0,
};

function matches(item: PaletteItem, query: string): boolean {
  if (!query) return true;
  const q = query.toLowerCase();
  return (
    item.name.toLowerCase().includes(q) ||
    item.type.toLowerCase().includes(q) ||
    item.description.toLowerCase().includes(q)
  );
}

export default function NodePalette({ disabledTypes = [] }: NodePaletteProps) {
  const [query, setQuery] = useState('');
  const [hoveredType, setHoveredType] = useState<NodeType | null>(null);
  const disabledSet = useMemo(() => new Set(disabledTypes), [disabledTypes]);

  const filtered = useMemo(
    () =>
      CATEGORIES.map((cat) => ({
        ...cat,
        items: cat.items.filter((item) => matches(item, query)),
      })).filter((cat) => cat.items.length > 0),
    [query],
  );

  const onDragStart = (item: PaletteItem) => (e: DragEvent<HTMLDivElement>) => {
    if (disabledSet.has(item.type)) {
      e.preventDefault();
      return;
    }
    e.dataTransfer.setData(
      'application/reactflow',
      JSON.stringify({ nodeType: item.type }),
    );
    e.dataTransfer.effectAllowed = 'move';
  };

  return (
    <div style={containerStyle} data-testid="node-palette">
      <div style={searchWrapStyle}>
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search nodes…"
          style={searchStyle}
        />
      </div>
      <div style={scrollStyle}>
        {filtered.length === 0 ? (
          <div
            style={{
              padding: '16px 14px',
              fontSize: 12,
              color: '#94a3b8',
              fontFamily: 'inherit',
            }}
          >
            No nodes match "{query}"
          </div>
        ) : (
          filtered.map((cat) => (
            <div key={cat.name}>
              <div style={categoryLabelStyle}>{cat.name}</div>
              {cat.items.map((item) => {
                const isDisabled = disabledSet.has(item.type);
                const isHovered = hoveredType === item.type && !isDisabled;
                // Map back to the flat ordered list to compute the 1-9 shortcut
                // digit so the visible number always matches the keyboard.
                const flatIdx = PALETTE_ITEMS.findIndex((p) => p.type === item.type);
                const shortcutDigit = flatIdx >= 0 && flatIdx < 9 ? flatIdx + 1 : null;
                const style: CSSProperties = {
                  ...cardBaseStyle,
                  cursor: isDisabled ? 'not-allowed' : 'grab',
                  opacity: isDisabled ? 0.45 : 1,
                  background: isHovered ? '#f1f5f9' : 'transparent',
                };
                return (
                  <div
                    key={item.type}
                    draggable={!isDisabled}
                    onDragStart={onDragStart(item)}
                    onMouseEnter={() => setHoveredType(item.type)}
                    onMouseLeave={() => setHoveredType(null)}
                    style={style}
                    title={
                      isDisabled
                        ? `${item.name} is already placed`
                        : shortcutDigit
                          ? `${item.description} — press ${shortcutDigit}`
                          : item.description
                    }
                    data-node-type={item.type}
                    data-disabled={isDisabled || undefined}
                  >
                    <span
                      style={{
                        fontSize: 18,
                        lineHeight: 1,
                        width: 22,
                        textAlign: 'center',
                        flexShrink: 0,
                      }}
                      aria-hidden
                    >
                      {item.icon}
                    </span>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div
                        style={{
                          fontSize: 13,
                          fontWeight: 600,
                          color: '#0f172a',
                          textDecoration: isDisabled ? 'line-through' : 'none',
                          display: 'flex',
                          alignItems: 'center',
                          gap: 6,
                        }}
                      >
                        <span>{item.name}</span>
                        {shortcutDigit !== null && (
                          <kbd
                            data-testid={`palette-shortcut-${item.type}`}
                            style={{
                              fontSize: 10,
                              fontWeight: 600,
                              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                              color: '#64748b',
                              background: '#f1f5f9',
                              border: '1px solid #e2e8f0',
                              borderRadius: 4,
                              padding: '0 5px',
                              lineHeight: '14px',
                              minWidth: 14,
                              textAlign: 'center',
                              opacity: isDisabled ? 0.5 : 1,
                            }}
                          >
                            {shortcutDigit}
                          </kbd>
                        )}
                      </div>
                      <div
                        style={{
                          fontSize: 11,
                          color: '#64748b',
                          whiteSpace: 'nowrap',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                        }}
                      >
                        {isDisabled ? 'Placed' : item.description}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          ))
        )}
      </div>
      <div style={footerStyle}>Press 1–9 to insert at center</div>
    </div>
  );
}
