// frontend/src/pages/ChatDemoPage.tsx
//
// End-to-end demo of the realtime-modules useChat + usePresence +
// useFileUpload hooks. Mounts a dedicated GatewaySocketProvider so it operates
// independently of the main app WebSocket context — useful for hook
// integration testing without touching production state.
//
// Chrome is 100% @connorhoehn/ui-components: ChannelHeader + Banner + Button +
// the integrations/realtime-modules WrappedChatPanel (message list + composer +
// typing banner + attachments) and WrappedPresencePanel (roster), bound
// directly to the realtime-modules hooks. No hand-rolled HTML/CSS, no inline
// style={{...}} (load-bearing FE rule).
//
// ATTACHMENTS: the bytes never touch the WebSocket. The gateway coerces every
// frame to a UTF-8 string, so binary over the socket is impossible by
// construction; the socket carries the transfer's EVENTS (started, progress,
// complete) and the bytes ride an authenticated HTTP PUT. That split is not a
// workaround — it is what lets everyone in the channel watch a transfer they
// are not party to.
//
// Route: /chat-demo

import { useCallback, useState } from 'react';
import {
  GatewaySocketProvider,
  useGateway,
  useChat,
  usePresence,
  useFileUpload,
  useAttachmentSrc,
  type CompletedTransfer,
} from '@connorhoehn/realtime-modules/client';
import { Banner, Button } from '@connorhoehn/ui-components';
import { ChannelHeader, PageSection } from '@connorhoehn/ui-components/shared';
import {
  WrappedChatPanel,
  WrappedPresencePanel,
} from '@connorhoehn/ui-components/integrations/realtime-modules';
import { useIdentityContext } from '../contexts/IdentityContext';
import { getGatewayConfig } from '../config/gateway';

const CHANNEL = 'chat:demo-room';

/** 25 MiB — matches the gateway's FILEUPLOAD_MAX_BYTES default. Enforcing it
 *  here too means an oversized file is refused before it wastes a transfer. */
const MAX_FILE_BYTES = 25 * 1024 * 1024;

// ---------------------------------------------------------------------------
// Inner panel — rendered inside GatewaySocketProvider so hooks have context
// ---------------------------------------------------------------------------

function ChatDemoInner({ displayName, idToken }: { displayName: string; idToken?: string }) {
  const { clientId, connectionState } = useGateway();
  const chat = useChat(CHANNEL);
  const presence = usePresence(CHANNEL);
  const [fileError, setFileError] = useState<string | null>(null);

  const { srcFor } = useAttachmentSrc({ getToken: () => idToken });

  /**
   * A landed transfer becomes a chat message.
   *
   * This fires on EVERY client, not just the sender's — which is deliberate,
   * but it means only one of them may write the message or the channel gets N
   * copies of the same file. The uploader writes it; everyone else has already
   * rendered the transfer and simply waits for the message to arrive by the
   * normal chat path, so the file lands in everybody's thread at the same
   * position in the ordering.
   */
  const handleComplete = useCallback(
    (transfer: CompletedTransfer) => {
      if (!transfer.mine) return;
      chat.sendMessage('', {
        displayName,
        attachments: [
          {
            id: transfer.transferId,
            name: transfer.filename,
            size: transfer.size,
            contentType: transfer.contentType,
            url: transfer.downloadUrl,
            ...(transfer.width ? { width: transfer.width } : {}),
            ...(transfer.height ? { height: transfer.height } : {}),
            ...(transfer.preview ? { preview: transfer.preview } : {}),
          },
        ],
      });
    },
    [chat, displayName],
  );

  const upload = useFileUpload(CHANNEL, { displayName, onComplete: handleComplete });

  return (
    <div className="min-h-screen bg-[var(--color-surface-panel,#f8fafc)] font-sans">
      <ChannelHeader
        name="Chat Demo"
        memberCount={presence.roster.length}
        description={`useChat + usePresence + useFileUpload • channel: ${CHANNEL} • ${connectionState}`}
        online={connectionState === 'connected'}
      />

      <div className="p-6 max-w-[720px] mx-auto space-y-4">
        {/* Presence roster */}
        <PageSection title={`Online (${presence.roster.length})`}>
          <WrappedPresencePanel presence={presence} currentClientId={clientId} />
        </PageSection>

        {fileError && (
          <Banner variant="error" onDismiss={() => setFileError(null)}>
            {fileError}
          </Banner>
        )}

        {/* Chat — message list + composer + typing banner + attachments */}
        <WrappedChatPanel
          chat={chat}
          presence={presence}
          upload={upload}
          currentActor={displayName}
          attachmentSrc={srcFor}
          maxFileSize={MAX_FILE_BYTES}
          onFileError={setFileError}
          disabled={connectionState !== 'connected'}
        />

        {/* Controls row */}
        <div className="flex gap-2">
          <Button variant="secondary" size="sm" onClick={() => chat.loadHistory(50)}>
            Load history
          </Button>
        </div>

        <Banner variant="info">
          <strong>How to test:</strong> Open this page in two browser windows. Messages,
          presence and file transfers sync in real time via the gateway. Drag an image onto
          the thread in one window and watch it upload in the other.
        </Banner>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Page wrapper — owns GatewaySocketProvider
// ---------------------------------------------------------------------------

export function ChatDemoPage() {
  const { idToken, displayName } = useIdentityContext();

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
      features={['chat', 'presence', 'fileupload']}
    >
      <ChatDemoInner displayName={displayName ?? 'anonymous'} idToken={idToken ?? undefined} />
    </GatewaySocketProvider>
  );
}
