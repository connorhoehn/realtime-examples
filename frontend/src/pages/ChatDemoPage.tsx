// frontend/src/pages/ChatDemoPage.tsx
//
// End-to-end demo of the realtime-modules v0.7.0 useChat + usePresence hooks.
// Mounts a dedicated GatewaySocketProvider so it operates independently of the
// main app WebSocket context — useful for hook integration testing without
// touching production state.
//
// Chrome is 100% @connorhoehn/ui-components: ChannelHeader + Banner + Button +
// the integrations/realtime-modules WrappedChatPanel (message list + composer +
// typing banner) and WrappedPresencePanel (roster), bound directly to the
// realtime-modules hooks. No hand-rolled HTML/CSS, no inline style={{...}}
// (load-bearing FE rule).
//
// Route: /chat-demo

import {
  GatewaySocketProvider,
  useGateway,
  useChat,
  usePresence,
} from '@connorhoehn/realtime-modules/client';
import { Banner, Button } from '@connorhoehn/ui-components/shared';
import { ChannelHeader, PageSection } from '@connorhoehn/ui-components/shared';
import {
  WrappedChatPanel,
  WrappedPresencePanel,
} from '@connorhoehn/ui-components/integrations/realtime-modules';
import { useIdentityContext } from '../contexts/IdentityContext';
import { getGatewayConfig } from '../config/gateway';

const CHANNEL = 'chat:demo-room';

// ---------------------------------------------------------------------------
// Inner panel — rendered inside GatewaySocketProvider so hooks have context
// ---------------------------------------------------------------------------

function ChatDemoInner() {
  const { clientId, connectionState } = useGateway();
  const chat = useChat(CHANNEL);
  const presence = usePresence(CHANNEL);

  return (
    <div className="min-h-screen bg-[var(--color-surface-panel,#f8fafc)] font-sans">
      <ChannelHeader
        name="Chat Demo"
        memberCount={presence.roster.length}
        description={`useChat + usePresence (realtime-modules v0.7.0) • channel: ${CHANNEL} • ${connectionState}`}
        online={connectionState === 'connected'}
      />

      <div className="p-6 max-w-[680px] mx-auto space-y-4">
        {/* Presence roster */}
        <PageSection title={`Online (${presence.roster.length})`}>
          <WrappedPresencePanel presence={presence} currentClientId={clientId} />
        </PageSection>

        {/* Chat — message list + composer + typing banner */}
        <WrappedChatPanel chat={chat} presence={presence} />

        {/* Controls row */}
        <div className="flex gap-2">
          <Button variant="secondary" size="sm" onClick={() => chat.loadHistory(50)}>
            Load history
          </Button>
        </div>

        <Banner variant="info">
          <strong>How to test:</strong> Open this page in two browser windows. Messages and
          presence sync in real time via the gateway. Use <em>Load history</em> to backfill
          persisted messages.
        </Banner>
      </div>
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
      <div className="p-6">
        <Banner variant="error" title="VITE_WS_URL is not set">
          Cannot connect to gateway.
        </Banner>
      </div>
    );
  }

  return (
    <GatewaySocketProvider
      url={wsUrl}
      token={idToken ?? undefined}
      channel={CHANNEL}
      features={['chat', 'presence']}
    >
      <ChatDemoInner />
    </GatewaySocketProvider>
  );
}
