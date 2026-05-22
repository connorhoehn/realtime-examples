// frontend/src/pages/CollabDocDemoPage.tsx
//
// End-to-end demo of real-time collaborative document editing via
// useCRDT + SharedTextEditor from realtime-modules.
// Mounts a dedicated GatewaySocketProvider so it operates independently
// of the main app WebSocket context — open in two browser windows to see
// changes sync in real time.
//
// Route: /collab-demo
//
// TODO(ui-components): AppShell is not exported by any public subpath
// (lives in src/components/layout/ which has no build entry in vite.config.ts
// and no "./layout" key in package.json exports). Until it is promoted to a
// public subpath, this page uses a plain Tailwind wrapper instead of
// <AppShell>. Track at: ui-components issue — export AppShell via "./layout".

import { useState } from 'react';
import {
  GatewaySocketProvider,
  useGateway,
  useCRDT,
  usePresence,
  SharedTextEditor,
} from '@connorhoehn/realtime-modules/client';
import { ChannelHeader, Banner } from '@connorhoehn/ui-components/shared';
import { WrappedPresencePanel } from '@connorhoehn/ui-components/integrations/realtime-modules';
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
  const { sendMessage, onMessage, currentChannel, connectionState, clientId } = useGateway();
  const presence = usePresence(CHANNEL);

  const { content, applyLocalEdit, hasConflict, dismissConflict } = useCRDT({
    sendMessage,
    onMessage,
    currentChannel,
    connectionState,
  });

  const isConnected = connectionState === 'connected';

  return (
    <div className="min-h-screen bg-[var(--color-surface-panel,#f8fafc)] font-sans">
      <ChannelHeader
        name="Collaborative Document Demo"
        memberCount={presence.roster.length}
        description={`useCRDT + SharedTextEditor • channel: ${CHANNEL} • ${connectionState}`}
        online={isConnected}
      />

      <div className="p-6 max-w-3xl mx-auto space-y-4">
        <WrappedPresencePanel presence={presence} currentClientId={clientId} />

        {!isConnected ? (
          <Banner variant="info">Connecting to gateway…</Banner>
        ) : (
          <SharedTextEditor
            content={content}
            applyLocalEdit={applyLocalEdit}
            hasConflict={hasConflict}
            onDismissConflict={dismissConflict}
          />
        )}

        <Banner variant="success">
          <strong>How to test:</strong> Open this page in two browser windows. Type in one —
          changes sync to the other via the gateway CRDT service. Refresh either window to reload
          from the persisted snapshot in DynamoDB.
        </Banner>

        <p className="text-[12px] text-[var(--color-text-tertiary,#94a3b8)]">
          Channel: <code>{CHANNEL}</code>
          {' · '}
          Status: <code>{connectionState}</code>
          {' · '}
          Content length: {content.length} chars
        </p>
      </div>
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
      <Banner variant="error">
        VITE_WS_URL is not set — cannot connect to gateway.
      </Banner>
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
