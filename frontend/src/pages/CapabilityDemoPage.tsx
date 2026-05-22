// frontend/src/pages/CapabilityDemoPage.tsx
//
// Multi-hook composition demo showcasing the full realtime-modules capability
// stack via the useChannel (v0.7.8) composite hook and the useFeatureFlag
// (v0.7.7) hook.
//
// useChannel bundles useChat + usePresence + useReactions + useActivity into a
// single call. useFeatureFlag drives the chat-thread-view experiment flag.
//
// Route: /capability-demo

import { useState, useCallback } from 'react';
import {
  GatewaySocketProvider,
  useChannel,
  useFeatureFlag,
  useNotifications,
} from '@connorhoehn/realtime-modules/client';
import type {
  Notification,
  UseNotificationsResult,
} from '@connorhoehn/realtime-modules/client';
import { useIdentityContext } from '../contexts/IdentityContext';
import { getGatewayConfig } from '../config/gateway';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const CHANNEL = 'chat:capability-demo';

const REACTION_EMOJIS = ['👍', '❤️', '🎉', '🚀', '👀', '😂', '🔥', '💯'] as const;

// ---------------------------------------------------------------------------
// Feature-flag banner
// ---------------------------------------------------------------------------

function FeatureFlagBanner() {
  const { enabled, isLoading, variant } = useFeatureFlag('chat-thread-view');

  const bg = enabled ? '#ecfdf5' : '#f8fafc';
  const borderColor = enabled ? '#6ee7b7' : '#e2e8f0';
  const labelColor = enabled ? '#065f46' : '#64748b';

  return (
    <div
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        gap: 8,
        alignItems: 'center',
        padding: '8px 12px',
        borderRadius: 8,
        border: `1px solid ${borderColor}`,
        background: bg,
        fontSize: 12,
        color: labelColor,
        marginBottom: '0.75rem',
      }}
    >
      <span style={{ fontWeight: 700, letterSpacing: '0.04em' }}>useFeatureFlag</span>
      <code style={{ background: '#f1f5f9', padding: '1px 5px', borderRadius: 4 }}>
        chat-thread-view
      </code>
      {isLoading ? (
        <span style={{ color: '#94a3b8' }}>loading…</span>
      ) : (
        <>
          <span
            style={{
              padding: '1px 8px',
              borderRadius: 10,
              fontWeight: 700,
              fontSize: 11,
              background: enabled ? '#34d399' : '#e2e8f0',
              color: enabled ? '#fff' : '#64748b',
            }}
          >
            {enabled ? 'ENABLED' : 'DISABLED'}
          </span>
          {variant && (
            <span style={{ color: '#6d28d9', fontWeight: 600 }}>variant={variant}</span>
          )}
        </>
      )}
      <span style={{ color: '#94a3b8', marginLeft: 'auto', fontSize: 11 }}>
        Set{' '}
        <code style={{ background: '#f1f5f9', padding: '1px 4px', borderRadius: 3 }}>
          {'FEATURE_FLAGS_JSON=\'{"chat-thread-view":{"enabled":true}}\''}
        </code>{' '}
        on the gateway to enable.
      </span>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Sub-panels — inline components to match realtime-modules data shapes
// ---------------------------------------------------------------------------

/** Flat message list (default view) */
function FlatView({
  messages,
}: {
  messages: ReturnType<typeof useChannel>['chat'] extends null ? never : ReturnType<typeof useChannel>['chat']['messages'];
}) {
  if (!messages || messages.length === 0) {
    return (
      <div style={{ color: '#94a3b8', fontSize: 13, textAlign: 'center', paddingTop: '2rem' }}>
        No messages yet. Say hello!
      </div>
    );
  }

  return (
    <>
      {messages.map((m) => (
        <div
          key={m.id}
          style={{ padding: '4px 0', borderBottom: '1px solid #f1f5f9', fontSize: 14 }}
        >
          <strong style={{ color: '#1e40af' }}>
            {(m.metadata?.displayName as string | undefined) ?? m.clientId.slice(0, 8)}
          </strong>
          <span style={{ color: '#374151' }}>: {m.message}</span>
          <span style={{ float: 'right', fontSize: 11, color: '#94a3b8' }}>
            {new Date(m.timestamp).toLocaleTimeString()}
          </span>
        </div>
      ))}
    </>
  );
}

/** Threaded stub — shown when the chat-thread-view flag is on */
function ThreadedView({
  messages,
  variant,
}: {
  messages: ReturnType<typeof useChannel>['chat'] extends null ? never : ReturnType<typeof useChannel>['chat']['messages'];
  variant: string | undefined;
}) {
  return (
    <div
      style={{
        padding: '0.75rem',
        borderRadius: 6,
        background: '#f0fdf4',
        border: '1px dashed #86efac',
        fontSize: 13,
        color: '#166534',
      }}
    >
      <div style={{ fontWeight: 700, marginBottom: 4 }}>
        Thread view (flag: chat-thread-view{variant ? ` / ${variant}` : ''})
      </div>
      <div style={{ color: '#4ade80', fontSize: 12, marginBottom: 8 }}>
        Stub — full thread UI ships in a later iteration.
      </div>
      {/* Render messages flat as placeholder */}
      <FlatView messages={messages} />
    </div>
  );
}

/** Presence roster section — avatar pills with status badge */
function PresenceRoster({
  roster,
}: {
  roster: NonNullable<ReturnType<typeof useChannel>['presence']>['roster'];
}) {
  return (
    <section style={styles.panel}>
      <div style={styles.panelLabel}>Online ({roster.length})</div>
      {roster.length === 0 ? (
        <div style={styles.emptyHint}>No one here yet…</div>
      ) : (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {roster.map((entry) => {
            const name =
              (entry.metadata?.displayName as string | undefined) ??
              entry.clientId.slice(0, 8);
            const initials = name.slice(0, 2).toUpperCase();
            const isAway = entry.status === 'away' || entry.status === 'busy';
            return (
              <div
                key={entry.clientId}
                title={`${name} · ${entry.status}`}
                style={{
                  position: 'relative',
                  width: 34,
                  height: 34,
                  borderRadius: '50%',
                  background: isAway ? '#64748b' : '#2563eb',
                  color: '#fff',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: 12,
                  fontWeight: 600,
                  flexShrink: 0,
                }}
              >
                {initials}
                <span
                  style={{
                    position: 'absolute',
                    bottom: 0,
                    right: 0,
                    width: 10,
                    height: 10,
                    borderRadius: '50%',
                    background: entry.status === 'online' ? '#22c55e' : '#f59e0b',
                    border: '2px solid #fff',
                  }}
                />
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

/** Reaction strip + per-emoji tally */
function ReactionsPanel({
  reactions,
  onReact,
}: {
  reactions: NonNullable<ReturnType<typeof useChannel>['reactions']>['reactions'];
  onReact: (emoji: string) => void;
}) {
  const counts: Record<string, number> = {};
  for (const r of reactions) {
    counts[r.emoji] = (counts[r.emoji] ?? 0) + 1;
  }

  return (
    <section style={styles.panel}>
      <div style={styles.panelLabel}>Reactions</div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 8 }}>
        {REACTION_EMOJIS.map((emoji) => (
          <button
            key={emoji}
            onClick={() => onReact(emoji)}
            style={{
              fontSize: 18,
              background: 'none',
              border: '1px solid #e2e8f0',
              borderRadius: 6,
              padding: '2px 6px',
              cursor: 'pointer',
              lineHeight: 1.4,
            }}
            title={`React with ${emoji}`}
          >
            {emoji}
          </button>
        ))}
      </div>

      {Object.keys(counts).length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
          {Object.entries(counts)
            .sort((a, b) => b[1] - a[1])
            .map(([emoji, count]) => (
              <span
                key={emoji}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 3,
                  fontSize: 12,
                  background: '#f1f5f9',
                  border: '1px solid #e2e8f0',
                  borderRadius: 12,
                  padding: '1px 7px',
                }}
              >
                {emoji}
                <span style={{ color: '#64748b', fontWeight: 600 }}>{count}</span>
              </span>
            ))}
        </div>
      )}
    </section>
  );
}

/** Activity feed — recent channel events */
function ActivityFeed({
  events,
}: {
  events: NonNullable<ReturnType<typeof useChannel>['activity']>['events'];
}) {
  return (
    <section style={styles.panel}>
      <div style={styles.panelLabel}>Activity</div>
      {events.length === 0 ? (
        <div style={styles.emptyHint}>No activity yet</div>
      ) : (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 4,
            maxHeight: 160,
            overflowY: 'auto',
          }}
        >
          {[...events]
            .reverse()
            .slice(0, 20)
            .map((ev, i) => (
              <div
                key={i}
                style={{ display: 'flex', gap: 6, alignItems: 'baseline', fontSize: 12 }}
              >
                <span style={{ color: '#94a3b8', flexShrink: 0 }}>
                  {new Date(ev.timestamp).toLocaleTimeString()}
                </span>
                <span style={{ color: '#475569', fontWeight: 600, flexShrink: 0 }}>
                  {ev.displayName ?? ev.userId ?? '?'}
                </span>
                <span style={{ color: '#64748b' }}>{ev.eventType}</span>
              </div>
            ))}
        </div>
      )}
    </section>
  );
}

/** Notification inbox — user-scoped, survives channel switches */
function NotificationInbox({ hook }: { hook: UseNotificationsResult }) {
  const { notifications, unreadCount, markAsRead, markAllRead, clearAll } = hook;

  return (
    <section style={styles.panel}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          marginBottom: 6,
        }}
      >
        <div style={styles.panelLabel}>
          Notifications
          {unreadCount > 0 && (
            <span
              style={{
                marginLeft: 6,
                background: '#ef4444',
                color: '#fff',
                borderRadius: 10,
                fontSize: 10,
                fontWeight: 700,
                padding: '0 5px',
                lineHeight: '16px',
                display: 'inline-block',
              }}
            >
              {unreadCount}
            </span>
          )}
        </div>
        <div style={{ display: 'flex', gap: 6 }}>
          {unreadCount > 0 && (
            <button onClick={markAllRead} style={styles.microBtn}>
              Mark all read
            </button>
          )}
          {notifications.length > 0 && (
            <button onClick={clearAll} style={styles.microBtn}>
              Clear
            </button>
          )}
        </div>
      </div>

      {notifications.length === 0 ? (
        <div style={styles.emptyHint}>No notifications</div>
      ) : (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 4,
            maxHeight: 140,
            overflowY: 'auto',
          }}
        >
          {[...notifications]
            .reverse()
            .slice(0, 15)
            .map((n: Notification) => (
              <div
                key={n.id}
                onClick={() => markAsRead(n.id)}
                style={{
                  fontSize: 12,
                  padding: '4px 8px',
                  borderRadius: 6,
                  background: n.read ? '#f8fafc' : '#eff6ff',
                  border: '1px solid',
                  borderColor: n.read ? '#e2e8f0' : '#bfdbfe',
                  cursor: n.read ? 'default' : 'pointer',
                }}
              >
                <div style={{ fontWeight: 600, color: '#1e40af' }}>{n.title}</div>
                {n.body && <div style={{ color: '#475569', marginTop: 1 }}>{n.body}</div>}
                <div style={{ color: '#94a3b8', marginTop: 2 }}>
                  {new Date(n.timestamp).toLocaleTimeString()}
                </div>
              </div>
            ))}
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Inner panel — inside GatewaySocketProvider context
// ---------------------------------------------------------------------------

function CapabilityDemoInner() {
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

  const [draft, setDraft] = useState('');

  const handleSubmit = useCallback(
    (e: React.FormEvent) => {
      e.preventDefault();
      const text = draft.trim();
      if (!text) return;
      chat?.sendMessage(text);
      setDraft('');
    },
    [draft, chat],
  );

  const messages = chat?.messages ?? [];

  return (
    <div style={{ padding: '1.5rem', maxWidth: 1100, margin: '0 auto' }}>
      {/* Page header */}
      <div
        style={{
          marginBottom: '1rem',
          borderBottom: '1px solid #e2e8f0',
          paddingBottom: '0.75rem',
        }}
      >
        <h1 style={{ margin: 0, fontSize: 20, fontWeight: 600, color: '#0f172a' }}>
          Capability Demo
        </h1>
        <p style={{ margin: '0.25rem 0 0', fontSize: 13, color: '#64748b' }}>
          <code>useChannel</code> (v0.7.8) composite +{' '}
          <code>useFeatureFlag</code> (v0.7.7) + <code>useNotifications</code> — channel:{' '}
          <code>{CHANNEL}</code>
        </p>
      </div>

      {/* Feature-flag banner — always visible, shows live flag state */}
      <FeatureFlagBanner />

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: '1fr 300px',
          gap: '1rem',
          alignItems: 'start',
        }}
      >
        {/* ── Left: chat column ── */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
          {/* Message list — switches between flat and threaded based on flag */}
          <div
            style={{
              border: '1px solid #e2e8f0',
              borderRadius: 8,
              minHeight: 280,
              maxHeight: 420,
              overflowY: 'auto',
              padding: '0.75rem',
              background: '#f8fafc',
            }}
          >
            {threadViewEnabled ? (
              <ThreadedView messages={messages} variant={variant} />
            ) : (
              <FlatView messages={messages} />
            )}
          </div>

          {/* Compose form */}
          <form onSubmit={handleSubmit} style={{ display: 'flex', gap: 8 }}>
            <input
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder="Type a message…"
              style={{
                flex: 1,
                padding: '8px 12px',
                fontSize: 14,
                border: '1px solid #e2e8f0',
                borderRadius: 6,
                outline: 'none',
                fontFamily: 'inherit',
              }}
            />
            <button
              type="submit"
              disabled={!draft.trim()}
              style={{
                padding: '8px 18px',
                fontSize: 14,
                fontWeight: 600,
                background: '#2563eb',
                color: '#fff',
                border: 'none',
                borderRadius: 6,
                cursor: draft.trim() ? 'pointer' : 'not-allowed',
                opacity: draft.trim() ? 1 : 0.5,
              }}
            >
              Send
            </button>
          </form>

          {/* Utility row */}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button onClick={() => chat?.loadHistory(50)} style={styles.utilBtn}>
              Load chat history
            </button>
            <button onClick={() => activity?.loadHistory(25)} style={styles.utilBtn}>
              Load activity history
            </button>
            <button onClick={() => presence?.setStatus('away')} style={styles.utilBtn}>
              Set status: away
            </button>
            <button onClick={() => presence?.setStatus('online')} style={styles.utilBtn}>
              Set status: online
            </button>
          </div>

          {/* Reactions panel */}
          <ReactionsPanel
            reactions={reactions?.reactions ?? []}
            onReact={(emoji) => reactions?.react(emoji)}
          />
        </div>

        {/* ── Right: info column ── */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
          <PresenceRoster roster={presence?.roster ?? []} />
          <ActivityFeed events={activity?.events ?? []} />
          <NotificationInbox hook={notifications} />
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
      <div style={{ padding: '1.5rem', color: '#dc2626', fontFamily: 'monospace' }}>
        VITE_WS_URL is not set — cannot connect to gateway.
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

// ---------------------------------------------------------------------------
// Shared inline styles
// ---------------------------------------------------------------------------

const styles = {
  panel: {
    border: '1px solid #e2e8f0',
    borderRadius: 8,
    padding: '0.75rem',
    background: '#fff',
  } satisfies React.CSSProperties,

  panelLabel: {
    fontSize: 11,
    fontWeight: 700,
    color: '#94a3b8',
    textTransform: 'uppercase' as const,
    letterSpacing: '0.06em',
    marginBottom: 8,
  } satisfies React.CSSProperties,

  emptyHint: {
    fontSize: 12,
    color: '#94a3b8',
  } satisfies React.CSSProperties,

  utilBtn: {
    padding: '4px 10px',
    fontSize: 12,
    border: '1px solid #e2e8f0',
    borderRadius: 6,
    background: '#fff',
    color: '#374151',
    cursor: 'pointer',
  } satisfies React.CSSProperties,

  microBtn: {
    padding: '2px 8px',
    fontSize: 11,
    border: '1px solid #e2e8f0',
    borderRadius: 5,
    background: '#fff',
    color: '#64748b',
    cursor: 'pointer',
  } satisfies React.CSSProperties,
} as const;
