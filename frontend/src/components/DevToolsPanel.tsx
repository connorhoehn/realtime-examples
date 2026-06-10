// frontend/src/components/DevToolsPanel.tsx
//
// Dev Tools slide-out panel — moved verbatim out of AppLayout (Wave C3).
// Shows the error display, error panel, tabbed event log, and the raw
// clientId/sessionToken footer.
//
// TODO(ui-components): migrate this hand-rolled slide-out (inline styles,
// moved as-is from AppLayout) to a ui-components Drawer/SidePanel composite
// once one exists — tracked as follow-up, not redesigned mid-restructure.

import type { GatewayError } from '../types/gateway';
import { ErrorDisplay } from './ErrorDisplay';
import { ErrorPanel } from './ErrorPanel';
import { TabbedEventLog } from './TabbedEventLog';
import type { LogEntry } from './TabbedEventLog';

export function DevToolsPanel({
  onClose,
  lastError,
  errors,
  logEntries,
  clientId,
  sessionToken,
}: {
  onClose: () => void;
  lastError: GatewayError | null;
  errors: GatewayError[];
  logEntries: LogEntry[];
  clientId: string | null;
  sessionToken: string | null;
}) {
  return (
    <div style={{
      position: 'fixed',
      top: 53,
      right: 0,
      bottom: 0,
      width: 480,
      background: '#ffffff',
      borderLeft: '1px solid #e2e8f0',
      boxShadow: '-4px 0 12px rgba(0,0,0,0.08)',
      zIndex: 900,
      display: 'flex',
      flexDirection: 'column',
      overflow: 'hidden',
    }}>
      <div style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: '0.75rem 1rem',
        borderBottom: '1px solid #e2e8f0',
      }}>
        <span style={{ fontSize: '0.875rem', fontWeight: 600, color: '#0f172a' }}>
          Dev Tools
        </span>
        <button
          onClick={onClose}
          style={{
            background: 'none',
            border: 'none',
            cursor: 'pointer',
            fontSize: '1.25rem',
            color: '#94a3b8',
            lineHeight: 1,
            padding: '0 4px',
          }}
        >
          x
        </button>
      </div>
      <div style={{ flex: 1, overflow: 'auto', padding: '1rem' }}>
        <ErrorDisplay error={lastError} />
        <ErrorPanel errors={errors} />
        <TabbedEventLog entries={logEntries} />
        <div
          style={{
            fontSize: '0.75rem',
            color: '#94a3b8',
            fontFamily: 'monospace',
            marginTop: '0.5rem',
          }}
        >
          clientId: {clientId ?? '—'} | sessionToken: {sessionToken ? sessionToken.slice(0, 8) + '…' : '—'}
        </div>
      </div>
    </div>
  );
}
