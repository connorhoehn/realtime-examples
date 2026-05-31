// frontend/src/components/ConnectionStatus.tsx
import { StatusDot } from '@connorhoehn/ui-components';
import type { ConnectionState } from '../types/gateway';

interface Props {
  state: ConnectionState;
}

const STATE_CONFIG: Record<ConnectionState, { label: string; color: string }> = {
  idle:          { label: 'Idle',          color: '#6b7280' },
  connecting:    { label: 'Connecting…',   color: '#f59e0b' },
  connected:     { label: 'Connected',     color: '#10b981' },
  reconnecting:  { label: 'Reconnecting…', color: '#f59e0b' },
  disconnected:  { label: 'Disconnected',  color: '#ef4444' },
};

export function ConnectionStatus({ state }: Props) {
  const cfg = STATE_CONFIG[state];
  const pulsing = state === 'connecting' || state === 'reconnecting';
  // The wrapping span carries the e2e selectors:
  // - `connected-indicator` testid only in `connected` state (positive-signal wait,
  //   used by AppShell.waitForConnected + e2e/tests/ws/heartbeat-reconnect.spec.ts).
  // - `connection-status` otherwise, with `data-connection-state` for state inspection.
  return (
    <span
      data-testid={state === 'connected' ? 'connected-indicator' : 'connection-status'}
      data-connection-state={state}
      style={{ fontFamily: 'monospace' }}
    >
      <StatusDot
        color={cfg.color}
        pulse={pulsing}
        label={cfg.label}
        size="sm"
      />
    </span>
  );
}
