// frontend/src/components/CursorCanvas.tsx
//
// Freeform cursor overlay — absolute-positioned container with mousemove
// broadcasting and remote cursor circles.
//
// Part of Phase 07 presence/cursors. Renders a bounded area where mouse
// movement is tracked and broadcast, and remote users' cursors are shown
// as colored circles with their initials.
//
// Migrated to ui-components composites + Tailwind token classes (repo
// CLAUDE.md frontend rule). Board size and per-cursor position are the only
// genuinely dynamic values, so they flow through the `--board-w`/`--board-h`
// and `--cursor-x`/`--cursor-y` CSS custom properties already defined for
// CanvasCursorBoard in index.css (see 3a9d533e) — reused as-is here rather
// than duplicated, since both components share the same bounded-canvas shape.
import { Avatar, Card } from '@connorhoehn/ui-components/shared';
import type { RemoteCursor } from '../hooks/useCursors';
import { identityToColor, identityToInitials } from '../utils/identity';

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

interface CursorCanvasProps {
  cursors: Map<string, RemoteCursor>;
  localCursor?: RemoteCursor | null;
  onMouseMove: (x: number, y: number) => void;
  width?: number;
  height?: number;
}

export function CursorCanvas({
  cursors,
  localCursor,
  onMouseMove,
  width = 600,
  height = 300,
}: CursorCanvasProps) {
  function handleMouseMove(e: React.MouseEvent<HTMLDivElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    onMouseMove(x, y);
  }

  return (
    <Card
      onMouseMove={handleMouseMove}
      padding="none"
      className="cursor-board-frame relative cursor-none cursor-board-grid overflow-hidden"
      style={{ '--board-w': `${width}px`, '--board-h': `${height}px` } as React.CSSProperties}
    >
      {/* Label */}
      <span className="absolute top-1 left-1 text-text-tertiary text-xs p-1 pointer-events-none select-none">
        Move your mouse here
      </span>

      {/* Local cursor circle */}
      {localCursor && (localCursor.metadata.mode as string) === 'freeform' && (() => {
        const lx = localCursor.position.x as number;
        const ly = localCursor.position.y as number;
        return (
          <div
            className="cursor-marker absolute -translate-x-1/2 -translate-y-1/2 z-[11] pointer-events-none select-none opacity-80"
            style={{ '--cursor-x': `${lx}px`, '--cursor-y': `${ly}px` } as React.CSSProperties}
          >
            <Avatar
              name="You"
              initials="You"
              size={24}
              color="#3b82f6"
              className="border-2 border-dashed border-white text-[9px]"
            />
          </div>
        );
      })()}

      {/* Remote cursor circles */}
      {Array.from(cursors.values()).map((cursor) => {
        const x = cursor.position.x as number;
        const y = cursor.position.y as number;
        const color = identityToColor(
          (cursor.metadata.displayName as string | undefined) ?? cursor.clientId
        );
        const initials = identityToInitials(
          (cursor.metadata.displayName as string | undefined) ?? cursor.clientId.slice(0, 2)
        );

        return (
          <div
            key={cursor.clientId}
            className="cursor-marker absolute -translate-x-1/2 -translate-y-1/2 z-10 pointer-events-none select-none"
            style={{ '--cursor-x': `${x}px`, '--cursor-y': `${y}px` } as React.CSSProperties}
          >
            <Avatar name={initials} initials={initials} size={24} color={color} />
          </div>
        );
      })}
    </Card>
  );
}
