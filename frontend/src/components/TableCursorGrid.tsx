// frontend/src/components/TableCursorGrid.tsx
//
// 10-row x 6-column spreadsheet grid.
// Broadcasts cell-click positions via the cursor service (mode: 'table').
// Renders colored cell-border indicators with initials badges for remote cursors
// that have metadata.mode === 'table'.
//
// Migrated to ui-components' Table primitives + Tailwind token classes (repo
// CLAUDE.md frontend rule). Per-cursor border color/width/stacking-offset/
// z-index/opacity are genuinely dynamic (identityToColor + a per-cell
// stacking index), so — following the CanvasCursorBoard precedent
// (commit 3a9d533e) — they flow through CSS custom properties (`--cell-cursor-*`
// in index.css) rather than a `style={{}}` literal carrying layout. The local
// cursor's info-tone highlight and the "You" chip are fixed, non-dynamic
// values, so they stay plain static Tailwind classes / a Chip.

import {
  Avatar,
  Chip,
  Table,
  TableBody,
  TableHead,
  TableRow,
  TableTd,
  TableTh,
} from '@connorhoehn/ui-components/shared';
import type { RemoteCursor } from '../hooks/useCursors';
import { identityToColor, identityToInitials } from '../utils/identity';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface TableCursorGridProps {
  cursors: Map<string, RemoteCursor>;
  localCursor?: RemoteCursor | null;
  onCellClick: (row: number, col: number) => void;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const COL_HEADERS = ['A', 'B', 'C', 'D', 'E', 'F'];
const ROW_COUNT = 10;

const HEADER_CELL_CLASS =
  'bg-surface-inset text-center p-1.5 min-w-[40px] border border-border';
const COL_HEADER_CELL_CLASS =
  'bg-surface-inset text-center p-1.5 min-w-[80px] border border-border';
const DATA_CELL_CLASS =
  'relative p-2 min-w-[80px] h-[30px] border border-border cursor-pointer bg-surface';

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function TableCursorGrid({ cursors, localCursor, onCellClick }: TableCursorGridProps) {
  // Determine local cursor cell position.
  let localCursorKey: string | null = null;
  if (localCursor && (localCursor.metadata as Record<string, unknown>).mode === 'table') {
    const pos = localCursor.position as { row?: number; col?: number };
    if (pos.row != null && pos.col != null) {
      localCursorKey = `${pos.row},${pos.col}`;
    }
  }

  // Build a lookup: "row,col" -> RemoteCursor[] for efficient cell lookup.
  const cellCursors = new Map<string, RemoteCursor[]>();
  cursors.forEach((cursor) => {
    if ((cursor.metadata as Record<string, unknown>).mode !== 'table') return;
    const pos = cursor.position as { row?: number; col?: number };
    if (pos.row == null || pos.col == null) return;
    const key = `${pos.row},${pos.col}`;
    const existing = cellCursors.get(key) ?? [];
    existing.push(cursor);
    cellCursors.set(key, existing);
  });

  return (
    <div className="overflow-auto border border-border rounded">
      <Table className="border-collapse w-full">
        <TableHead>
          <TableRow>
            {/* empty corner cell */}
            <TableTh className={HEADER_CELL_CLASS} />
            {COL_HEADERS.map((header) => (
              <TableTh key={header} className={COL_HEADER_CELL_CLASS}>
                {header}
              </TableTh>
            ))}
          </TableRow>
        </TableHead>
        <TableBody>
          {Array.from({ length: ROW_COUNT }, (_, rowIndex) => (
            <TableRow key={rowIndex}>
              {/* Row header */}
              <TableTh className={HEADER_CELL_CLASS}>{rowIndex + 1}</TableTh>

              {/* Data cells */}
              {COL_HEADERS.map((_, colIndex) => {
                const key = `${rowIndex},${colIndex}`;
                const remoteCursorsOnCell = cellCursors.get(key) ?? [];

                return (
                  <TableTd
                    key={colIndex}
                    onClick={() => onCellClick(rowIndex, colIndex)}
                    className={DATA_CELL_CLASS}
                  >
                    {/* Local cursor cell highlight */}
                    {localCursorKey === key && (
                      <>
                        <div className="absolute inset-0 border-2 border-dashed border-info rounded pointer-events-none select-none z-[9]" />
                        <Chip
                          solid
                          tone="info"
                          size="xs"
                          className="absolute -top-2.5 right-0 z-[19] whitespace-nowrap pointer-events-none select-none"
                        >
                          You
                        </Chip>
                      </>
                    )}

                    {/* Render a colored border overlay + initials badge for each remote cursor on this cell */}
                    {remoteCursorsOnCell.map((cursor, i) => {
                      const color = identityToColor(
                        (cursor.metadata.displayName as string | undefined) ?? cursor.clientId
                      );
                      const initials = identityToInitials(
                        (cursor.metadata.displayName as string | undefined) ?? cursor.clientId.slice(0, 2)
                      );
                      const borderWidth = 3 - Math.min(i, 1); // slight visual stacking
                      const cursorVars = {
                        '--cell-cursor-color': color,
                        '--cell-cursor-border-width': `${borderWidth}px`,
                        '--cell-cursor-opacity': 1 - i * 0.15,
                        '--cell-cursor-z': 10 + i,
                        '--cell-cursor-badge-z': 20 + i,
                        '--cell-cursor-offset': `${i * 22}px`,
                      } as React.CSSProperties;
                      return (
                        <div key={cursor.clientId} style={cursorVars}>
                          {/* Cell-border indicator */}
                          <div className="cell-cursor-border absolute inset-0 rounded pointer-events-none select-none" />
                          {/* Initials badge */}
                          <Avatar
                            name={initials}
                            initials={initials}
                            size={16}
                            color={color}
                            className="cell-cursor-avatar absolute pointer-events-none select-none text-[9px] whitespace-nowrap"
                          />
                        </div>
                      );
                    })}
                  </TableTd>
                );
              })}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
