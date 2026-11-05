// frontend/src/pages/CapabilityDemoPage.tsx
//
// Multi-hook composition demo showcasing the full realtime-modules capability
// stack via the useChannel (v0.7.8) composite hook and the useFeatureFlag
// (v0.7.7) hook.
//
// useChannel bundles useChat + usePresence + useReactions + useActivity into a
// single call. useFeatureFlag drives the chat-thread-view experiment flag.
//
// Chrome is 100% @connorhoehn/ui-components: ChannelHeader + Banner + Card +
// Chip + Button + ReactionsBar + the integrations/realtime-modules Wrapped*
// adapters (WrappedChatPanel / WrappedPresencePanel / WrappedActivityPanel /
// WrappedNotificationCenter) bound directly to the realtime-modules hooks.
// No hand-rolled HTML/CSS, no inline style={{...}} (load-bearing FE rule).
//
// Route: /capability-demo

import {
  GatewaySocketProvider,
  useGateway,
  useChannel,
  useFeatureFlag,
  useNotifications,
} from '@connorhoehn/realtime-modules/client';
import { Banner, Card, Chip, Button } from '@connorhoehn/ui-components/shared';
import { ReactionsBar } from '@connorhoehn/ui-components/social';
import { ChannelHeader, PageSection } from '@connorhoehn/ui-components/shared';
import {
  WrappedChatPanel,
  WrappedPresencePanel,
  WrappedActivityPanel,
  WrappedNotificationCenter,
} from '@connorhoehn/ui-components/integrations/realtime-modules';
import { useIdentityContext } from '../contexts/IdentityContext';
import { getGatewayConfig } from '../config/gateway';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const CHANNEL = 'chat:capability-demo';

const REACTION_EMOJIS = ['👍', '❤️', '🎉', '🚀', '👀', '😂', '🔥', '💯'] as const;

// ---------------------------------------------------------------------------
// Feature-flag banner — drives the experimental thread view, shows live state
// ---------------------------------------------------------------------------

function FeatureFlagBanner() {
  const { enabled, isLoading, variant } = useFeatureFlag('chat-thread-view');

  return (
    <Banner variant={enabled ? 'success' : 'info'} title="useFeatureFlag">
      <span className="inline-flex flex-wrap items-center gap-2 text-[12px]">
        <Chip mono size="xs">
          chat-thread-view
        </Chip>
        {isLoading ? (
          <span className="text-[var(--color-text-tertiary,#94a3b8)]">loading…</span>
        ) : (
          <>
            <Chip tone={enabled ? 'success' : 'neutral'} solid size="xs" uppercase>
              {enabled ? 'enabled' : 'disabled'}
            </Chip>
            {variant && (
              <Chip tone="info" size="xs">
                variant={variant}
              </Chip>
            )}
          </>
        )}
        <span className="text-[var(--color-text-tertiary,#94a3b8)]">
          Set{' '}
          <code>{'FEATURE_FLAGS_JSON=\'{"chat-thread-view":{"enabled":true}}\''}</code>{' '}
          on the gateway to enable.
        </span>
      </span>
    </Banner>
  );
}

// ---------------------------------------------------------------------------
// Inner panel — inside GatewaySocketProvider context
// ---------------------------------------------------------------------------

function CapabilityDemoInner() {
  const { clientId } = useGateway();

  // ── useChannel composite (v0.7.8) ──────────────────────────────────────────
  // Replaces 4 separate hook calls (useChat + usePresence + useReactions +
  // useActivity) with a single composite that shares the same channel string.
  const { chat, presence, reactions, activity } = useChannel(CHANNEL, {
    features: { chat: true, presence: true, reactions: true, activity: true },
  });

  // ── useFeatureFlag (v0.7.7) ────────────────────────────────────────────────
  // Drives the experimental thread view. Falls back to disabled when the
  // gateway's /api/feature-flags endpoint is not yet wired.
  const { enabled: threadViewEnabled, variant } = useFeatureFlag('chat-thread-view');

  const notifications = useNotifications();

  // Reaction tally for the ReactionsBar chips.
  const reactionSummary = (() => {
    const counts: Record<string, number> = {};
    for (const r of reactions?.reactions ?? []) {
      counts[r.emoji] = (counts[r.emoji] ?? 0) + 1;
    }
    return Object.entries(counts)
      .sort((a, b) => b[1] - a[1])
      .map(([emoji, count]) => ({ emoji, count }));
  })();

  return (
    <div className="min-h-screen bg-[var(--color-surface-panel,#f8fafc)] font-sans">
      <ChannelHeader
        name="Capability Demo"
        memberCount={presence?.roster.length}
        description={`useChannel (v0.7.8) + useFeatureFlag (v0.7.7) + useNotifications • channel: ${CHANNEL}`}
        online
      />

      <div className="p-6 max-w-[1100px] mx-auto space-y-4">
        {/* Feature-flag banner — always visible, shows live flag state */}
        <FeatureFlagBanner />

        <div className="flex flex-wrap gap-4 items-start">
          {/* ── Left: chat column ── */}
          <div className="flex flex-1 min-w-[272px] flex-col gap-3">
            {threadViewEnabled && (
              <Banner variant="success">
                <strong>Thread view</strong> (flag: chat-thread-view
                {variant ? ` / ${variant}` : ''}) — stub; full thread UI ships in a
                later iteration. Messages render flat below.
              </Banner>
            )}

            {chat && (
              <WrappedChatPanel chat={chat} presence={presence ?? undefined} />
            )}

            {/* Utility row */}
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" size="sm" onClick={() => chat?.loadHistory(50)}>
                Load chat history
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => activity?.loadHistory(25)}
              >
                Load activity history
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => presence?.setStatus('away')}
              >
                Set status: away
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => presence?.setStatus('online')}
              >
                Set status: online
              </Button>
            </div>

            {/* Reactions — picker + per-emoji tally */}
            <Card padding="md">
              <PageSection title="Reactions">
                <ReactionsBar
                  reactions={reactionSummary}
                  onReact={(emoji) => reactions?.react(emoji)}
                  pickerEmojis={REACTION_EMOJIS}
                />
              </PageSection>
            </Card>
          </div>

          {/* ── Right: info column ── */}
          <div className="flex w-[320px] shrink-0 flex-col gap-3">
            {presence && (
              <Card padding="md">
                <PageSection title={`Online (${presence.roster.length})`}>
                  <WrappedPresencePanel presence={presence} currentClientId={clientId} />
                </PageSection>
              </Card>
            )}

            {activity && (
              <Card padding="md">
                <PageSection title="Activity">
                  <WrappedActivityPanel activity={activity} />
                </PageSection>
              </Card>
            )}

            <WrappedNotificationCenter notifications={notifications} />
          </div>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Page wrapper — owns GatewaySocketProvider
// ---------------------------------------------------------------------------

export function CapabilityDemoPage() {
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
      features={['chat', 'presence', 'reactions', 'activity']}
    >
      <CapabilityDemoInner />
    </GatewaySocketProvider>
  );
}
