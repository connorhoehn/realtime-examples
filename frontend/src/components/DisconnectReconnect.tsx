// frontend/src/components/DisconnectReconnect.tsx
//
// Developer control: drop and restore the WebSocket connection with a single
// click so the reconnection flow can be observed without touching the terminal.

import type { ConnectionState } from '../types/gateway';

interface Props {
  connectionState: ConnectionState;
  onDisconnect: () => void;
  onReconnect: () => void;
}

export function DisconnectReconnect({ connectionState, onDisconnect, onReconnect }: Props) {
  const isDisconnected = connectionState === 'disconnected';
  const isActiveOrConnecting =
    connectionState === 'connected' ||
    connectionState === 'connecting' ||
    connectionState === 'reconnecting';

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
      <button
        onClick={onDisconnect}
        disabled={isDisconnected}
        style={{
          padding: '0.375rem 0.75rem',
          background: isDisconnected ? 'var(--color-surface-hover)' : 'var(--color-danger-bg)',
          color: isDisconnected ? 'var(--color-text-tertiary)' : 'var(--color-danger)',
          border: '1px solid',
          borderColor: isDisconnected ? 'var(--color-border-field)' : 'var(--color-danger-border)',
          borderRadius: '4px',
          cursor: isDisconnected ? 'not-allowed' : 'pointer',
          fontFamily: 'monospace',
          fontSize: '0.875rem',
        }}
      >
        Disconnect
      </button>

      <button
        onClick={onReconnect}
        disabled={isActiveOrConnecting}
        style={{
          padding: '0.375rem 0.75rem',
          background: isActiveOrConnecting ? 'var(--color-surface-hover)' : 'var(--color-success-bg)',
          color: isActiveOrConnecting ? 'var(--color-text-tertiary)' : 'var(--color-success-fg)',
          border: '1px solid',
          borderColor: isActiveOrConnecting ? 'var(--color-border-field)' : 'var(--color-success-border)',
          borderRadius: '4px',
          cursor: isActiveOrConnecting ? 'not-allowed' : 'pointer',
          fontFamily: 'monospace',
          fontSize: '0.875rem',
        }}
      >
        Reconnect
      </button>

      <span style={{ color: 'var(--color-text-secondary)', fontSize: '0.75rem', fontFamily: 'monospace' }}>
        state: <strong>{connectionState}</strong>
      </span>
    </div>
  );
}
