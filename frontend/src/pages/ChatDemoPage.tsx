// frontend/src/pages/ChatDemoPage.tsx
//
// End-to-end demo of the realtime-modules v0.7.0 useChat + usePresence hooks.
// Mounts a dedicated GatewaySocketProvider so it operates independently of the
// main app WebSocket context — useful for hook integration testing without
// touching production state.
//
// Route: /chat-demo

import { useState } from 'react';
import {
  GatewaySocketProvider,
  useChat,
  usePresence,
} from '@connorhoehn/realtime-modules/client';
import { useIdentityContext } from '../contexts/IdentityContext';
import { getGatewayConfig } from '../config/gateway';

// ---------------------------------------------------------------------------
// Inner panel — rendered inside GatewaySocketProvider so hooks have context
// ---------------------------------------------------------------------------

function ChatDemoInner() {
  const [channel] = useState('chat:demo-room');
  const { messages, sendMessage, loadHistory } = useChat(channel);
  const { roster } = usePresence(channel);

  const [draft, setDraft] = useState('');

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text) return;
    sendMessage(text);
    setDraft('');
  };

  return (
    <div style={{ padding: '1.5rem', maxWidth: 720, margin: '0 auto' }}>
      {/* Header */}
      <div style={{ marginBottom: '1rem', borderBottom: '1px solid #e2e8f0', paddingBottom: '0.75rem' }}>
        <h1 style={{ margin: 0, fontSize: 20, fontWeight: 600, color: '#0f172a' }}>
          Chat Demo
        </h1>
        <p style={{ margin: '0.25rem 0 0', fontSize: 13, color: '#64748b' }}>
          End-to-end demo of <code>useChat</code> + <code>usePresence</code> from realtime-modules v0.7.0
          &nbsp;&mdash;&nbsp;channel: <code>{channel}</code>
        </p>
      </div>

      {/* Presence roster */}
      <div style={{ marginBottom: '1rem' }}>
        <div style={{ fontSize: 12, fontWeight: 600, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 6 }}>
          Online ({roster.length})
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {roster.length === 0 ? (
            <span style={{ fontSize: 13, color: '#94a3b8' }}>No one here yet...</span>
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
                    background: '#3b82f6', color: '#fff',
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

      {/* Message list */}
      <div
        style={{
          border: '1px solid #e2e8f0', borderRadius: 8,
          minHeight: 240, maxHeight: 400, overflowY: 'auto',
          padding: '0.75rem', marginBottom: '0.75rem',
          background: '#f8fafc',
        }}
      >
        {messages.length === 0 ? (
          <div style={{ color: '#94a3b8', fontSize: 13, textAlign: 'center', paddingTop: '2rem' }}>
            No messages yet. Say hello!
          </div>
        ) : (
          messages.map((m) => (
            <div key={m.id} style={{ padding: '4px 0', borderBottom: '1px solid #e2e8f0', fontSize: 14 }}>
              <strong style={{ color: '#1e40af' }}>{m.clientId.slice(0, 8)}</strong>
              {m.metadata?.displayName ? (
                <span style={{ color: '#64748b', fontSize: 12 }}> ({m.metadata.displayName as string})</span>
              ) : null}
              <span style={{ color: '#374151' }}>: {m.message}</span>
              <span style={{ float: 'right', fontSize: 11, color: '#94a3b8' }}>
                {new Date(m.timestamp).toLocaleTimeString()}
              </span>
            </div>
          ))
        )}
      </div>

      {/* Controls row */}
      <div style={{ display: 'flex', gap: 8, marginBottom: '0.75rem' }}>
        <button
          onClick={() => loadHistory(50)}
          style={{
            padding: '4px 12px', fontSize: 12, border: '1px solid #e2e8f0',
            borderRadius: 6, background: '#fff', color: '#374151', cursor: 'pointer',
          }}
        >
          Load history
        </button>
      </div>

      {/* Compose form */}
      <form onSubmit={handleSubmit} style={{ display: 'flex', gap: 8 }}>
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="Type a message..."
          style={{
            flex: 1, padding: '8px 12px', fontSize: 14,
            border: '1px solid #e2e8f0', borderRadius: 6,
            outline: 'none', fontFamily: 'inherit',
          }}
        />
        <button
          type="submit"
          disabled={!draft.trim()}
          style={{
            padding: '8px 18px', fontSize: 14, fontWeight: 600,
            background: '#2563eb', color: '#fff', border: 'none',
            borderRadius: 6, cursor: draft.trim() ? 'pointer' : 'not-allowed',
            opacity: draft.trim() ? 1 : 0.5,
          }}
        >
          Send
        </button>
      </form>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Page wrapper — owns GatewaySocketProvider
// ---------------------------------------------------------------------------

export function ChatDemoPage() {
  const { idToken } = useIdentityContext();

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
      channel="chat:demo-room"
      features={['chat', 'presence']}
    >
      <ChatDemoInner />
    </GatewaySocketProvider>
  );
}
