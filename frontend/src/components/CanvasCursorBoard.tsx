// frontend/src/components/CanvasCursorBoard.tsx
//
// Canvas cursor board — a bounded drawing area that broadcasts mouse position
// with tool/color/size metadata. Remote cursors appear as colored circles
// with tool labels. Ephemeral trail particles are added on every mousemove
// event (both local and remote) and auto-removed after 1000ms.
//
// Part of Phase 07, Plan 07-04 (CURS-06).
//
// Migrated to ui-components composites + Tailwind token classes (repo
// CLAUDE.md frontend rule). Genuinely dynamic per-cursor values — trail dot
// position/size (imperative DOM, can't go through React state without
// re-rendering on every mousemove) and cursor marker position/color — are
// threaded through CSS custom properties (`--cursor-x`, `--cursor-y`,
// `--cursor-color`) consumed by static classes in index.css, never a `style`
// literal carrying layout. `.cursor-board-grid` is likewise a static class
// (no per-instance JS needed at all) so it can stay theme-aware via
// `color-mix(... var(--color-text-primary) ...)`, matching the original
// exactly — the library's own precompiled `.cursor-canvas-grid` is NOT
// theme-aware (fixed rgba(0,0,0,.05)) and would regress the dark-mode grid.
import { useRef, useState, useCallback, useEffect } from 'react';
import { Avatar, Card, Chip, FilterChip, Slider } from '@connorhoehn/ui-components/shared';
import { ColorInput } from '@connorhoehn/ui-components';
import type { RemoteCursor, CanvasTool } from '../hooks/useCursors';
import { identityToColor, identityToInitials } from '../utils/identity';

// ---------------------------------------------------------------------------
// Trail helper — imperative DOM append, deliberately outside React so a fast
// drag doesn't re-render on every mousemove. The trail dot's own inline style
// is unavoidable here (it's not a React element at all, just a raw DOM node
// built for a one-shot fade-out), so it stays as direct `.style.*` writes.
// ---------------------------------------------------------------------------

function addTrail(
  boardRef: React.RefObject<HTMLDivElement | null>,
  x: number,
  y: number,
  tool: CanvasTool | string,
  color: string,
  size: number
) {
  const board = boardRef.current;
  if (!board) return;

  const dot = document.createElement('div');
  dot.style.position = 'absolute';
  dot.style.borderRadius = '50%';
  dot.style.pointerEvents = 'none';
  dot.style.zIndex = '5';

  const t = tool as CanvasTool;

  switch (t) {
    case 'pen':
      dot.style.width = '2px';
      dot.style.height = '2px';
      dot.style.backgroundColor = color;
      dot.style.opacity = '0.8';
      break;
    case 'brush':
      dot.style.width = `${size}px`;
      dot.style.height = `${size}px`;
      dot.style.backgroundColor = color;
      dot.style.opacity = '0.6';
      break;
    case 'eraser':
      dot.style.width = `${size}px`;
      dot.style.height = `${size}px`;
      dot.style.backgroundColor = 'color-mix(in srgb, var(--color-surface) 85%, transparent)';
      dot.style.border = '1px solid var(--color-border-emphasis)';
      dot.style.opacity = '0.7';
      break;
    case 'select':
    default:
      dot.style.width = '1px';
      dot.style.height = '1px';
      dot.style.backgroundColor = color;
      dot.style.opacity = '0.5';
      break;
  }

  // Position centered at cursor point.
  const dotSize = parseFloat(dot.style.width) || 2;
  dot.style.left = `${x - dotSize / 2}px`;
  dot.style.top = `${y - dotSize / 2}px`;

  board.appendChild(dot);

  setTimeout(() => {
    if (board.contains(dot)) {
      board.removeChild(dot);
    }
  }, 1000);
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

interface CanvasCursorBoardProps {
  cursors: Map<string, RemoteCursor>;
  localCursor?: RemoteCursor | null;
  onMouseMove: (x: number, y: number, tool: CanvasTool, color: string, size: number) => void;
  width?: number;
  height?: number;
}

export function CanvasCursorBoard({
  cursors,
  localCursor,
  onMouseMove,
  width = 600,
  height = 300,
}: CanvasCursorBoardProps) {
  const [tool, setTool] = useState<CanvasTool>('brush');
  // Literal hex, NOT a CSS var: this feeds <input type="color"> (via
  // ColorInput) and the broadcast cursor payload, neither of which can
  // resolve var().
  const [color, setColor] = useState('#007bff');
  const [size, setSize] = useState(5);

  // Ref to the board div — trail particles are appended here imperatively
  // to avoid React re-renders on every mousemove.
  const boardRef = useRef<HTMLDivElement>(null);

  // Throttle timer for 50ms leading-edge mousemove rate-limiting.
  const throttleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const handleMouseMove = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const rect = e.currentTarget.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;

      // Add local trail on every event (not throttled — visual feedback).
      addTrail(boardRef, x, y, tool, color, size);

      // Throttle broadcast: leading-edge 50ms.
      if (throttleTimerRef.current !== null) return;
      onMouseMove(x, y, tool, color, size);
      throttleTimerRef.current = setTimeout(() => {
        throttleTimerRef.current = null;
      }, 50);
    },
    [tool, color, size, onMouseMove]
  );

  const tools: CanvasTool[] = ['brush', 'pen', 'eraser', 'select'];
  const toolLabels: Record<CanvasTool, string> = {
    brush: 'Brush',
    pen: 'Pen',
    eraser: 'Eraser',
    select: 'Select',
  };

  // Render remote canvas cursors filtered by mode.
  const canvasCursors = Array.from(cursors.values()).filter(
    (c) => (c.metadata.mode as string) === 'canvas'
  );

  return (
    <div>
      {/* Tool controls row */}
      <div className="flex items-center gap-3 mb-2 flex-wrap">
        <div className="flex items-center gap-1">
          <span className="text-[11px] text-text-secondary">Tool:</span>
          {tools.map((t) => (
            <FilterChip key={t} active={tool === t} onClick={() => setTool(t)} size="sm">
              {toolLabels[t]}
            </FilterChip>
          ))}
        </div>

        <div className="flex items-center gap-1">
          <span className="text-[11px] text-text-secondary">Color:</span>
          <ColorInput value={color} onChange={setColor} aria-label="Cursor color" />
        </div>

        <div className="flex items-center gap-1">
          <span className="text-[11px] text-text-secondary">Size: {size}</span>
          <Slider
            min={1}
            max={50}
            value={size}
            onChange={(v) => setSize(Math.round(v))}
            readout={false}
            aria-label="Brush size"
            className="w-20"
          />
        </div>
      </div>

      {/* Board area */}
      <Card
        ref={boardRef}
        onMouseMove={handleMouseMove}
        padding="none"
        className="cursor-board-frame relative cursor-crosshair cursor-board-grid overflow-hidden"
        style={{ '--board-w': `${width}px`, '--board-h': `${height}px` } as React.CSSProperties}
      >
        {/* Board label */}
        <span className="absolute top-1 left-1 text-text-tertiary text-xs p-1 pointer-events-none select-none">
          Move your mouse here (canvas mode)
        </span>

        {/* Local canvas cursor */}
        {localCursor && (localCursor.metadata.mode as string) === 'canvas' && (() => {
          const lx = localCursor.position.x as number;
          const ly = localCursor.position.y as number;
          const localTool = (localCursor.metadata.tool as CanvasTool | undefined) ?? 'brush';
          return (
            <div
              className="cursor-marker absolute -translate-x-1/2 -translate-y-1/2 flex flex-col items-center z-[11] pointer-events-none select-none opacity-70"
              style={{ '--cursor-x': `${lx}px`, '--cursor-y': `${ly}px` } as React.CSSProperties}
            >
              <Avatar
                name="You"
                initials="You"
                size={24}
                color="var(--color-info)"
                className="border-2 border-dashed border-white text-[9px]"
              />
              <Chip solid tone="info" size="sm" className="mt-0.5">
                You ({localTool})
              </Chip>
            </div>
          );
        })()}

        {/* Remote canvas cursors */}
        {canvasCursors.map((cursor) => {
          const cx = cursor.position.x as number;
          const cy = cursor.position.y as number;
          const cursorColor = identityToColor(
            (cursor.metadata.displayName as string | undefined) ?? cursor.clientId
          );
          const initials = identityToInitials(
            (cursor.metadata.displayName as string | undefined) ?? cursor.clientId.slice(0, 2)
          );
          const remoteTool = (cursor.metadata.tool as CanvasTool | undefined) ?? 'brush';
          const remoteSize = (cursor.metadata.size as number | undefined) ?? 5;

          return (
            <RemoteCursorWithTrail
              key={cursor.clientId}
              x={cx}
              y={cy}
              color={cursorColor}
              initials={initials}
              tool={remoteTool}
              size={remoteSize}
              boardRef={boardRef}
            />
          );
        })}
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------------------
// RemoteCursorWithTrail — sub-component that adds a trail whenever it renders
// with new position data.
// ---------------------------------------------------------------------------

interface RemoteCursorWithTrailProps {
  x: number;
  y: number;
  color: string;
  initials: string;
  tool: CanvasTool;
  size: number;
  boardRef: React.RefObject<HTMLDivElement | null>;
}

function RemoteCursorWithTrail({
  x,
  y,
  color,
  initials,
  tool,
  size,
  boardRef,
}: RemoteCursorWithTrailProps) {
  // Add a trail particle every time position changes.
  useEffect(() => {
    addTrail(boardRef, x, y, tool, color, size);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [x, y]);

  return (
    <div
      className="cursor-marker absolute -translate-x-1/2 -translate-y-1/2 flex flex-col items-center z-10 pointer-events-none select-none"
      style={{ '--cursor-x': `${x}px`, '--cursor-y': `${y}px` } as React.CSSProperties}
    >
      {/* Cursor circle with initials */}
      <Avatar name={initials} initials={initials} size={24} color={color} />

      {/* Tool label below cursor, dynamic per-user background color */}
      <div
        className="cursor-marker-label text-[11px] mt-0.5 text-white opacity-85 rounded-[3px] px-1 py-px whitespace-nowrap"
        style={{ '--cursor-color': color } as React.CSSProperties}
      >
        {initials} ({tool})
      </div>
    </div>
  );
}
