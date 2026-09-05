// frontend/src/components/CollapsibleSidebar.tsx
//
// Collapsible sidebar with connection controls, channel/presence, activity feed,
// and recent documents. Replaces the static PresencePanel + DisconnectReconnect
// sidebar in AppLayout.

import { useState, useMemo } from 'react';
import { ConversationList } from '@connorhoehn/ui-components/social';
import type { ActivityEvent } from '../hooks/useActivityBus';
import type { DocumentInfo } from '../hooks/useDocuments';
import { identityToColor, identityToInitials, presenceColorKey } from '../utils/identity';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface PresenceUser {
  clientId: string;
  /** Liveness label from the presence service — typically 'online' or
   * 'typing'; the gateway expires stale entries so other values are rare. */
  status: string;
  metadata: Record<string, unknown>;
}

type ConnectionState = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'disconnected';

export interface PipelineSidebarEntry {
  id: string;
  name: string;
  status: 'draft' | 'published' | 'archived';
  updatedAt: string;
  icon?: string;
}

export interface CollapsibleSidebarProps {
  // Connection
  connectionState: ConnectionState;
  onDisconnect: () => void;
  onReconnect: () => void;
  onCollapse?: () => void;
  /**
   * Opens a conversation with this person. Absent leaves the rows inert rather
   * than pretending to navigate somewhere.
   */
  /**
   * Open a conversation. The KIND is load-bearing: this list holds channels
   * and people, and routing a channel as if its name were a userId opened a
   * DM with nobody. The caller decides where each goes.
   */
  onOpenConversation?: (id: string, kind: 'dm' | 'channel') => void;
  /**
   * The user's DM threads, from the gateway's conversations index.
   *
   * This list used to be built from PRESENCE — whoever was online at that
   * moment — so it changed on every load, someone you have never messaged
   * outranked someone you message daily, and a conversation vanished the
   * instant its other party disconnected. Membership is durable; presence
   * only decorates it with the online dot.
   */
  conversations?: ReadonlyArray<{ channel: string; peers: string[] }>;
  /** userId → display name, for peers who are not currently online. */
  peopleNames?: ReadonlyMap<string, string>;

  // Channels / presence
  presenceUsers: PresenceUser[];
  currentClientId: string;
  currentChannel: string;

  // Activity
  activityEvents: ActivityEvent[];
  userId: string;

  // Documents
  documents: DocumentInfo[];
  onOpenDocument: (id: string) => void;

  // Pipelines (optional)
  pipelines?: PipelineSidebarEntry[];
  onOpenPipeline?: (id: string) => void;
  onSeeAllPipelines?: () => void;

  // Docked video panel slot (rendered between Activity and Documents)
  videoSlot?: React.ReactNode;

  /**
   * Optional handler — when provided, each non-self user in the presence list
   * gets a 📞 button that calls onCallUser(targetUserId, targetDisplayName).
   * Wires to the targeted-invite path on the gateway's call-service.
   */
  onCallUser?: (targetUserId: string, targetDisplayName: string) => void;

  /**
   * Optional handler — when provided, a "📞 Call N selected" pill appears
   * above the user list once one or more rows are selected via the multi-
   * select checkboxes. Fires with the deduped target list. The per-row 📞
   * shortcut still works independently for 1:1 calls.
   */
  onCallUsers?: (targets: Array<{ userId: string; displayName: string }>) => void;

  /**
   * W10 — userIds currently in an active call. Drives a small "in call"
   * dot next to the user's name + repurposes the per-row 📞 button to
   * "join their call" semantics (parent's onCallUser implementation
   * looks up the existing lobby instead of computing a fresh dm: one).
   */
  inCallUserIds?: Set<string>;
}

// ---------------------------------------------------------------------------
// Keyframes (injected once)
// ---------------------------------------------------------------------------

const STYLE_ID = '__collapsible-sidebar-keyframes';

function ensureKeyframes() {
  if (typeof document === 'undefined') return;
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    @keyframes fadeSlideIn {
      from { opacity: 0; transform: translateY(-6px); }
      to   { opacity: 1; transform: translateY(0); }
    }
    @keyframes mentionPulse {
      0%   { background-color: rgba(59,130,246,0.18); }
      50%  { background-color: rgba(59,130,246,0.08); }
      100% { background-color: rgba(59,130,246,0.18); }
    }
    @keyframes sidebar-incall-pulse {
      0%, 100% { opacity: 1; transform: scale(1); }
      50%      { opacity: 0.5; transform: scale(0.85); }
    }
  `;
  document.head.appendChild(style);
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function relativeTime(timestamp: string): string {
  const now = Date.now();
  const then = new Date(timestamp).getTime();
  const diffMs = now - then;
  if (diffMs < 0) return 'just now';
  const seconds = Math.floor(diffMs / 1000);
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

function eventIcon(eventType: string): string {
  if (eventType.includes('cursor')) return '\u25CE';     // cursor
  if (eventType.includes('chat')) return '\u2709';       // envelope
  if (eventType.includes('reaction')) return '\u2764';   // heart
  if (eventType.includes('join')) return '\u2192';        // arrow
  if (eventType.includes('leave')) return '\u2190';       // arrow
  if (eventType.includes('doc') || eventType.includes('edit')) return '\u270E'; // pencil
  if (eventType.includes('mention')) return '@';
  if (eventType.includes('presence')) return '\u25CF';    // dot
  return '\u2022'; // bullet
}

function eventDescription(event: ActivityEvent): string {
  const who = event.displayName ?? event.userId?.slice(0, 8) ?? 'Someone';
  const detail = event.detail;

  if (event.eventType.includes('chat')) {
    const text = typeof detail.text === 'string' ? detail.text : '';
    return `${who}: ${text}`;
  }
  if (event.eventType.includes('join')) return `${who} joined`;
  if (event.eventType.includes('leave')) return `${who} left`;
  if (event.eventType.includes('reaction')) {
    const emoji = typeof detail.emoji === 'string' ? detail.emoji : '';
    return `${who} reacted ${emoji}`;
  }
  if (event.eventType.includes('mention')) {
    const section = typeof detail.sectionTitle === 'string' ? detail.sectionTitle : '';
    return `${who} mentioned you${section ? ` in ${section}` : ''}`;
  }
  if (event.eventType.includes('edit') || event.eventType.includes('doc')) {
    const title = typeof detail.title === 'string' ? detail.title : '';
    return `${who} edited${title ? ` ${title}` : ''}`;
  }

  return `${who}: ${event.eventType}`;
}

function isMentionEvent(event: ActivityEvent, userId: string): boolean {
  if (event.eventType.includes('mention')) return true;
  const mentioned = event.detail.mentionedUsers;
  if (Array.isArray(mentioned) && mentioned.includes(userId)) return true;
  return false;
}

// ---------------------------------------------------------------------------
// Section styles
// ---------------------------------------------------------------------------

const sectionTitleStyle: React.CSSProperties = {
  fontSize: 11,
  fontWeight: 700,
  textTransform: 'uppercase',
  letterSpacing: '0.5px',
  color: 'var(--color-neutral)',
  margin: 0,
  cursor: 'pointer',
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  userSelect: 'none',
  padding: '8px 0',
};

const separatorStyle: React.CSSProperties = {
  borderTop: '1px solid var(--color-border)',
  margin: 0,
};

// ---------------------------------------------------------------------------
// CollapsibleSection
// ---------------------------------------------------------------------------

function CollapsibleSection({
  title,
  emoji,
  count,
  defaultExpanded = true,
  children,
}: {
  title: string;
  emoji?: string;
  count?: number;
  defaultExpanded?: boolean;
  children: React.ReactNode;
}) {
  const [expanded, setExpanded] = useState(defaultExpanded);

  return (
    <div>
      <div
        style={sectionTitleStyle}
        data-testid={`sidebar-section-${title.toLowerCase()}`}
        onClick={() => setExpanded(v => !v)}
        role="button"
        tabIndex={0}
        onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setExpanded(v => !v); } }}
      >
        <span style={{
          display: 'inline-block',
          transition: 'transform 0.2s ease',
          transform: expanded ? 'rotate(90deg)' : 'rotate(0deg)',
          fontSize: 10,
        }}>
          {'\u25B8'}
        </span>
        {emoji && <span style={{ fontSize: 12 }}>{emoji}</span>}
        <span>{title}</span>
        {typeof count === 'number' && count > 0 && (
          <span style={{
            marginLeft: 4,
            fontSize: 10,
            fontWeight: 600,
            color: 'var(--color-neutral)',
            background: 'var(--color-surface-emphasis)',
            borderRadius: 8,
            padding: '1px 6px',
            letterSpacing: 0,
            textTransform: 'none',
          }}>
            {count}
          </span>
        )}
      </div>
      <div style={{
        maxHeight: expanded ? 600 : 0,
        overflow: 'hidden',
        transition: 'max-height 0.25s ease',
      }}>
        {children}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function CollapsibleSidebar({
  connectionState,
  onDisconnect,
  onReconnect,
  onCollapse,
  onOpenConversation,
  conversations = [],
  peopleNames,
  presenceUsers,
  currentClientId,
  currentChannel,
  activityEvents,
  userId,
  documents,
  onOpenDocument,
  pipelines,
  onOpenPipeline,
  onSeeAllPipelines,
  videoSlot,
  onCallUser,
  onCallUsers,
  inCallUserIds,
}: CollapsibleSidebarProps) {
  ensureKeyframes();

  const recentEvents = useMemo(() => activityEvents.slice(0, 5), [activityEvents]);
  const recentDocs = useMemo(() => documents.slice(0, 5), [documents]);
  const pipelineList = pipelines ?? [];
  const visiblePipelines = useMemo(() => pipelineList.slice(0, 12), [pipelineList]);
  const showPipelinesSection = pipelines !== undefined;

  // Multi-select state for group calls. Keyed by userId (Cognito sub) so a
  // user with multiple tabs only counts once even though presence has one
  // row per clientId. Drives the "Call N selected" CTA below.
  const [selectedUserIds, setSelectedUserIds] = useState<Set<string>>(new Set());
  const toggleSelected = (id: string) => {
    setSelectedUserIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  // Map selected userIds → {userId, displayName} pairs by looking up the
  // latest displayName from presenceUsers. Drops anyone who's since gone
  // offline (their row disappeared between selection and CTA click).
  // The channel plus everyone present, as one list. Self is excluded: a row
  // offering to open a conversation with yourself is not an offer, and the
  // old roster's "(you)" line existed only to stop the self-row flickering
  // between two different shapes.
  const sidebarConversations = useMemo(() => {
    // Presence is a LOOKUP here, not the source of the list: it supplies the
    // name and the online dot for people the index already says you talk to.
    const online = new Map<string, { displayName: string }>();
    for (const u of presenceUsers) {
      const uid = u.metadata.userId as string | undefined;
      if (!uid) continue;
      online.set(uid, {
        displayName: (u.metadata.displayName as string | undefined) ?? uid,
      });
    }

    const rows = [
      {
        channel: currentChannel,
        kind: 'channel' as const,
        name: currentChannel,
        peers: [],
      },
    ];

    for (const c of conversations) {
      const peers = c.peers.filter((p) => p !== userId);
      if (peers.length === 0) continue;
      rows.push({
        channel: c.channel,
        kind: (peers.length > 1 ? 'group' : 'dm') as never,
        // Presence first (it has the freshest name), then the directory for
        // anyone offline, and only then the raw id.
        name: peers.map((p) => online.get(p)?.displayName ?? peopleNames?.get(p) ?? p).join(', '),
        peers: peers.map((p) => ({
          userId: p,
          displayName: online.get(p)?.displayName ?? peopleNames?.get(p) ?? p,
          online: online.has(p),
        })),
      } as never);
    }
    return rows;
  }, [currentChannel, presenceUsers, conversations, peopleNames, userId]);

  const selectedTargets = useMemo(() => {
    if (selectedUserIds.size === 0) return [];
    const byUserId = new Map<string, string>(); // userId → displayName
    for (const u of presenceUsers) {
      const uid = u.metadata.userId as string | undefined;
      if (!uid) continue;
      const name = (u.metadata.displayName as string | undefined) ?? u.clientId.slice(0, 8);
      byUserId.set(uid, name);
    }
    const out: Array<{ userId: string; displayName: string }> = [];
    for (const id of selectedUserIds) {
      const name = byUserId.get(id);
      if (name) out.push({ userId: id, displayName: name });
    }
    return out;
  }, [selectedUserIds, presenceUsers]);
  const selectionAvailable = !!onCallUsers;

  return (
    // testid: e2e/app-chrome-contrast.spec.ts measures the real rendered
    // colour of every section heading here in BOTH themes.
    <div data-testid="collapsible-sidebar" style={{ display: 'flex', flexDirection: 'column', gap: 0 }}>



      {/* ---- Conversations ----
           This was a 220-line roster: the current channel, then every present
           user as a row carrying a CHECKBOX and a 📞 button, plus a
           multi-select "call these people" CTA above them.

           All three are gone. The checkboxes and phone buttons duplicated
           `CallPickerPopover`, which the header's Call button already opens and
           which does group calls properly — so the sidebar was a second, worse
           way to start a call wedged into a list whose job is navigation. What
           is left is one ConversationList, the same component the social panel
           uses, so the two lists finally look like the same product. */}
      <CollapsibleSection title="Conversations">
        <ConversationList
          items={sidebarConversations}
          activeChannel={currentChannel}
          onSelect={(id) => {
            const row = sidebarConversations.find((r) => r.channel === id);
            onOpenConversation?.(id, row?.kind === 'channel' ? 'channel' : 'dm');
          }}
          emptyLabel="Nobody here yet"
          data-testid="sidebar-conversations"
        />
      </CollapsibleSection>

      <hr style={separatorStyle} />

      {/* ---- Activity ---- */}
      <CollapsibleSection title="Activity">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, paddingBottom: 4, position: 'relative' }}>
          {/* Fade gradient overlay at bottom */}
          {recentEvents.length > 3 && (
            <div style={{
              position: 'absolute',
              bottom: 0,
              left: 0,
              right: 0,
              height: 32,
              // Must fade INTO the sidebar's own surface, not into white:
              // the literal white smeared a light band across the activity
              // list in dark mode. `color-mix` gives the same colour at 0%
              // alpha for the transparent stop, so the ramp stays neutral
              // instead of washing through grey on a dark surface.
              background:
                'linear-gradient(to bottom, color-mix(in srgb, var(--color-surface-panel) 0%, transparent), var(--color-surface-panel))',
              pointerEvents: 'none',
              zIndex: 1,
            }} />
          )}
          {recentEvents.length === 0 && (
            <span style={{ fontSize: 12, color: 'var(--color-text-tertiary)', fontStyle: 'italic' }}>
              No recent activity
            </span>
          )}
          {recentEvents.map(event => {
            const isMention = isMentionEvent(event, userId);
            return (
              <div
                key={event.id}
                style={{
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: 6,
                  padding: '3px 4px',
                  borderRadius: 4,
                  fontSize: 12,
                  fontFamily: 'system-ui, -apple-system, sans-serif',
                  animation: isMention
                    ? 'mentionPulse 2s ease-in-out 3, fadeSlideIn 0.3s ease-out'
                    : 'fadeSlideIn 0.3s ease-out',
                  background: isMention ? 'rgba(59,130,246,0.10)' : 'transparent',
                }}
              >
                <span style={{ flexShrink: 0, width: 16, textAlign: 'center', color: 'var(--color-text-tertiary)' }}>
                  {eventIcon(event.eventType)}
                </span>
                <span style={{
                  flex: 1,
                  color: 'var(--color-text-secondary)',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}>
                  {eventDescription(event)}
                </span>
                <span style={{
                  flexShrink: 0,
                  fontSize: 10,
                  color: 'var(--color-text-tertiary)',
                  fontFamily: 'monospace',
                  whiteSpace: 'nowrap',
                }}>
                  {relativeTime(event.timestamp)}
                </span>
              </div>
            );
          })}
        </div>
      </CollapsibleSection>

      <hr style={separatorStyle} />

      {/* ---- Documents ---- */}
      <CollapsibleSection title="Documents">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, paddingBottom: 8 }}>
          {recentDocs.length === 0 && (
            <span style={{ fontSize: 12, color: 'var(--color-text-tertiary)', fontStyle: 'italic' }}>
              No documents
            </span>
          )}
          {recentDocs.map(doc => (
            <div
              key={doc.id}
              onClick={() => onOpenDocument(doc.id)}
              role="button"
              tabIndex={0}
              onKeyDown={e => { if (e.key === 'Enter') onOpenDocument(doc.id); }}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '4px 4px',
                borderRadius: 4,
                cursor: 'pointer',
                fontSize: 12,
                color: 'var(--color-text-secondary)',
                fontFamily: 'system-ui, -apple-system, sans-serif',
              }}
              onMouseEnter={e => { (e.currentTarget as HTMLDivElement).style.background = 'var(--color-surface-hover)'; }}
              onMouseLeave={e => { (e.currentTarget as HTMLDivElement).style.background = 'transparent'; }}
            >
              <span style={{
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                flex: 1,
              }}>
                {doc.title}
              </span>
              <span style={{
                flexShrink: 0,
                fontSize: 10,
                color: 'var(--color-text-tertiary)',
                fontFamily: 'monospace',
                marginLeft: 8,
              }}>
                {relativeTime(doc.updatedAt ?? doc.createdAt)}
              </span>
            </div>
          ))}
        </div>
      </CollapsibleSection>

      {/* ---- Pipelines ---- */}
      {showPipelinesSection && (
        <>
          <hr style={separatorStyle} />
          <CollapsibleSection title="Pipelines" emoji={'\u{1F500}'} count={pipelineList.length}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2, paddingBottom: 8 }}>
              {pipelineList.length === 0 && (
                <div style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '2px 4px',
                  fontSize: 12,
                  color: 'var(--color-text-tertiary)',
                  fontStyle: 'italic',
                  fontFamily: 'system-ui, -apple-system, sans-serif',
                }}>
                  <span>No pipelines yet</span>
                  {onSeeAllPipelines && (
                    <span
                      role="button"
                      tabIndex={0}
                      onClick={onSeeAllPipelines}
                      onKeyDown={e => { if (e.key === 'Enter') onSeeAllPipelines(); }}
                      style={{
                        fontSize: 11,
                        color: 'var(--color-info-fg)',
                        fontStyle: 'normal',
                        cursor: 'pointer',
                        marginLeft: 8,
                      }}
                    >
                      + New
                    </span>
                  )}
                </div>
              )}
              {visiblePipelines.map(p => (
                <div
                  key={p.id}
                  onClick={() => onOpenPipeline?.(p.id)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={e => { if (e.key === 'Enter') onOpenPipeline?.(p.id); }}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '4px 4px',
                    borderRadius: 4,
                    cursor: 'pointer',
                    fontSize: 12,
                    color: 'var(--color-text-secondary)',
                    fontFamily: 'system-ui, -apple-system, sans-serif',
                    gap: 6,
                    minWidth: 0,
                  }}
                  onMouseEnter={e => { (e.currentTarget as HTMLDivElement).style.background = 'var(--color-surface-hover)'; }}
                  onMouseLeave={e => { (e.currentTarget as HTMLDivElement).style.background = 'transparent'; }}
                >
                  <span style={{ flexShrink: 0, fontSize: 12, width: 16, textAlign: 'center' }}>
                    {p.icon ?? '\u{1F500}'}
                  </span>
                  <span style={{
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    flex: 1,
                  }}>
                    {p.name}
                  </span>
                  <span style={{
                    flexShrink: 0,
                    fontSize: 9,
                    fontWeight: 600,
                    textTransform: 'uppercase',
                    letterSpacing: '0.4px',
                    padding: '1px 6px',
                    borderRadius: 8,
                    color: p.status === 'published' ? 'var(--color-success-fg)' : 'var(--color-warning-fg)',
                    background: p.status === 'published' ? 'var(--color-success-bg)' : 'var(--color-warning-bg)',
                    fontFamily: 'system-ui, -apple-system, sans-serif',
                  }}>
                    {p.status}
                  </span>
                </div>
              ))}
              {pipelineList.length > 12 && onSeeAllPipelines && (
                <div
                  role="button"
                  tabIndex={0}
                  onClick={onSeeAllPipelines}
                  onKeyDown={e => { if (e.key === 'Enter') onSeeAllPipelines(); }}
                  style={{
                    padding: '4px 4px',
                    fontSize: 11,
                    color: 'var(--color-info-fg)',
                    cursor: 'pointer',
                    fontFamily: 'system-ui, -apple-system, sans-serif',
                  }}
                >
                  See all pipelines {'→'}
                </div>
              )}
            </div>
          </CollapsibleSection>
        </>
      )}

      {/* ---- Docked Video (bottom) ---- */}
      {videoSlot && (
        <>
          <hr style={separatorStyle} />
          <CollapsibleSection title="Video">
            {videoSlot}
          </CollapsibleSection>
        </>
      )}
    </div>
  );
}
