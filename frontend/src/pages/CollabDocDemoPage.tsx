// frontend/src/pages/CollabDocDemoPage.tsx
//
// End-to-end demo of real-time collaborative document editing via
// useCRDT + SharedTextEditor from realtime-modules.
// Mounts a dedicated GatewaySocketProvider so it operates independently
// of the main app WebSocket context — open in two browser windows to see
// changes sync in real time.
//
// Route: /collab-demo

import { useState } from 'react';
import {
  GatewaySocketProvider,
  useGateway,
  useCRDT,
  usePresence,
  SharedTextEditor,
} from '@connorhoehn/realtime-modules/client';
import { useIdentityContext } from '../contexts/IdentityContext';
import { getGatewayConfig } from '../config/gateway';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const CHANNEL = 'docs:demo-doc';

// ---------------------------------------------------------------------------
// Inner panel — rendered inside GatewaySocketProvider so hooks have context
// ---------------------------------------------------------------------------

function CollabDocDemoInner() {
  const { sendMessage, onMessage, currentChannel, connectionState } = useGateway();
  const { roster } = usePresence(CHANNEL);

  const { content, applyLocalEdit, hasConflict, dismissConflict } = useCRDT({
    sendMessage,
    onMessage,
    currentChannel,
    connectionState,
  });

  const isConnected = connectionState === 'connected';

  return (
    <div style={{ padding: '1.5rem', maxWidth: 800, margin: '0 auto' }}>
      {/* Header */}
      <div style={{ marginBottom: '1rem', borderBottom: '1px solid #e2e8f0', paddingBottom: '0.75rem' }}>
        <h1 style={{ margin: 0, fontSize: 20, fontWeight: 600, color: '#0f172a' }}>
          Collaborative Document Demo
        </h1>
        <p style={{ margin: '0.25rem 0 0', fontSize: 13, color: '#64748b' }}>
          End-to-end demo of <code>useCRDT</code> + <code>SharedTextEditor</code> from realtime-modules
          &nbsp;&mdash;&nbsp;channel: <code>{CHANNEL}</code>
        </p>
        <div style={{ marginTop: 6, display: 'flex', alignItems: 'center', gap: 6 }}>
          <span
            style={{
              display: 'inline-block',
              width: 8,
              height: 8,
              borderRadius: '50%',
              background: isConnected ? '#22c55e' : connectionState === 'connecting' || connectionState === 'reconnecting' ? '#f59e0b' : '#ef4444',
            }}
          />
          <span style={{ fontSize: 12, color: '#64748b', textTransform: 'capitalize' }}>
            {connectionState}
          </span>
        </div>
      </div>

      {/* Presence roster */}
      <div style={{ marginBottom: '1rem' }}>
        <div style={{ fontSize: 12, fontWeight: 600, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 6 }}>
          Collaborators ({roster.length})
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {roster.length === 0 ? (
            <span style={{ fontSize: 13, color: '#94a3b8' }}>No collaborators yet — open in another browser tab!</span>
          ) : (
            roster.map((entry) => {
              const name = (entry.metadata?.displayName as string | undefined) ?? entry.clientId.slice(0, 8);
              const initials = name.slice(0, 2).toUpperCase();
              return (
                <div
                  key={entry.clientId}
                  title={`${name} (${entry.status})`}
                  style={{
                    width: 32, height: 32, borderRadius: '50%',
                    background: '#8b5cf6', color: '#fff',
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                    fontSize: 12, fontWeight: 600,
                  }}
                >
                  {initials}
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* CRDT editor */}
      {!isConnected ? (
        <div
          style={{
            border: '1px solid #e2e8f0', borderRadius: 8,
            padding: '2rem', textAlign: 'center',
            color: '#94a3b8', fontSize: 14, background: '#f8fafc',
          }}
        >
          Connecting to gateway...
        </div>
      ) : (
        <SharedTextEditor
          content={content}
          applyLocalEdit={applyLocalEdit}
          hasConflict={hasConflict}
          onDismissConflict={dismissConflict}
        />
      )}

      {/* Instructions */}
      <div
        style={{
          marginTop: '1.25rem', padding: '0.75rem 1rem',
          background: '#f0fdf4', border: '1px solid #bbf7d0',
          borderRadius: 8, fontSize: 13, color: '#166534',
        }}
      >
        <strong>How to test:</strong> Open this page in two browser windows. Type in one — changes sync to the other via the gateway CRDT service. Refresh either window to reload from the persisted snapshot in DynamoDB.
      </div>

      <p style={{ marginTop: '0.75rem', fontSize: 12, color: '#94a3b8' }}>
        Channel: <code>{CHANNEL}</code>
        {' '}&bull;{' '}
        Status: <code>{connectionState}</code>
        {' '}&bull;{' '}
        Content length: {content.length} chars
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Page wrapper — owns GatewaySocketProvider
// ---------------------------------------------------------------------------

export function CollabDocDemoPage() {
  const { idToken } = useIdentityContext();
  const [channel] = useState(CHANNEL);

  let wsUrl: string;
  try {
    wsUrl = getGatewayConfig().wsUrl;
  } catch {
    return (
      <div style={{ padding: '1.5rem', color: '#dc2626', fontFamily: 'monospace' }}>
        VITE_WS_URL is not set — cannot connect to gateway.
      </div>
    );
  }

  return (
    <GatewaySocketProvider
      url={wsUrl}
      token={idToken ?? undefined}
      channel={channel}
      features={['presence']}
    >
      <CollabDocDemoInner />
    </GatewaySocketProvider>
  );
}
