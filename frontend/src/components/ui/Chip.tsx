// frontend/src/components/ui/Chip.tsx
//
// Status chip component with color mapping.

import { type CSSProperties, type ReactNode } from 'react';
import { statusColor } from '../pipelines/utils/statusColors';

export interface ChipProps {
  /** Status value for color mapping (succeeded, failed, running, etc.) */
  status?: string;
  /** Custom background color (overrides status color) */
  color?: string;
  /** Chip size */
  size?: 'sm' | 'md';
  children: ReactNode;
  style?: CSSProperties;
}

function getSizeStyles(size: 'sm' | 'md'): CSSProperties {
  switch (size) {
    case 'sm':
      return { padding: '2px 8px', fontSize: 11 };
    case 'md':
      return { padding: '4px 10px', fontSize: 12 };
  }
}

export function Chip({ status, color, size = 'md', children, style }: ChipProps) {
  const bgColor = color || (status ? statusColor(status) : '#6b7280');

  const chipStyles: CSSProperties = {
    display: 'inline-flex',
    alignItems: 'center',
    background: bgColor,
    color: '#fff',
    fontWeight: 600,
    borderRadius: 12,
    fontFamily: 'inherit',
    whiteSpace: 'nowrap',
    ...getSizeStyles(size),
    ...style,
  };

  return <span style={chipStyles}>{children}</span>;
}
