// frontend/src/components/DevToolsPanel.tsx
//
// Dev Tools slide-out panel — moved out of AppLayout (Wave C3), migrated
// to the @connorhoehn/ui-components <Drawer> composite in hub#1495.
// Shows the error display, error panel, tabbed event log, and the raw
// clientId/sessionToken footer. The Drawer owns positioning (right-side
// panel), dismissal (close button, Escape, backdrop click), and initial
// focus handling; AppLayout still controls mount/unmount via showDevTools.

import { Drawer } from '@connorhoehn/ui-components/shared';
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
    <Drawer
      open
      onClose={onClose}
      title="Dev Tools"
      width={480}
      data-testid="dev-tools-panel"
      footer={
        <div className="text-xs text-text-tertiary font-mono">
          clientId: {clientId ?? '—'} | sessionToken: {sessionToken ? sessionToken.slice(0, 8) + '…' : '—'}
        </div>
      }
    >
      <ErrorDisplay error={lastError} />
      <ErrorPanel errors={errors} />
      <TabbedEventLog entries={logEntries} />
    </Drawer>
  );
}
