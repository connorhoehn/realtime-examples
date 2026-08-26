// frontend/src/components/CollapsibleSidebar.tsx
//
// Collapsible sidebar with connection controls, channel/presence, activity feed,
// and recent documents. Replaces the static PresencePanel + DisconnectReconnect
// sidebar in AppLayout.

import { useState, useMemo } from 'react';
import { ConnectionPill } from '@connorhoehn/ui-components/shared';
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

  const isConnected = connectionState === 'connected';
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

      {/* ---- Connection controls ----
           The canonical pill is `<ConnectionPill>` from ui-components/shared;
           we render it `compact` here (dot-only) so the header carries the
           labeled badge and the sidebar still functions as the controls
           surface. Audit A7 + handoff #402 (v2.14.0). */}
      <div
        style={{ padding: '4px 0 8px', display: 'flex', alignItems: 'center', gap: 8 }}
      >
        <ConnectionPill state={connectionState} compact />
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 4 }}>
          {isConnected ? (
            <button
              onClick={onDisconnect}
              style={{
                fontSize: 11,
                padding: '2px 8px',
                border: '1px solid var(--color-border)',
                borderRadius: 4,
                background: 'var(--color-surface)',
                color: 'var(--color-neutral)',
                cursor: 'pointer',
                fontFamily: 'system-ui, -apple-system, sans-serif',
              }}
            >
              Disconnect
            </button>
          ) : (
            <button
              onClick={onReconnect}
              style={{
                fontSize: 11,
                padding: '2px 8px',
                border: '1px solid var(--color-info-border)',
                borderRadius: 4,
                background: 'var(--color-info-bg)',
                color: 'var(--color-info-fg)',
                cursor: 'pointer',
                fontFamily: 'system-ui, -apple-system, sans-serif',
              }}
            >
              Reconnect
            </button>
          )}
          {onCollapse && (
            <button
              onClick={onCollapse}
              title="Collapse sidebar"
              aria-label="Collapse sidebar"
              style={{
                width: 22,
                height: 22,
                border: 'none',
                background: 'transparent',
                color: 'var(--color-text-tertiary)',
                cursor: 'pointer',
                fontSize: 14,
                lineHeight: 1,
                padding: 0,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                borderRadius: 4,
              }}
            >{'\u2715'}</button>
          )}
        </div>
      </div>

      <hr style={separatorStyle} />

      {/* ---- Channels ---- */}
      <CollapsibleSection title="Channels">
        <div style={{ paddingBottom: 8 }}>
          <div style={{
            fontSize: 13,
            fontWeight: 600,
            color: 'var(--color-text-primary)',
            fontFamily: 'monospace',
            marginBottom: 6,
          }}>
            # {currentChannel}
          </div>

          {/* Multi-select call CTA — appears once ≥1 user is checked. The
              individual 📞 buttons still work as a 1:1 shortcut; this is
              the path for group calls. */}
          {selectionAvailable && selectedTargets.length > 0 && (
            <div style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              padding: '4px 8px',
              marginBottom: 6,
              borderRadius: 6,
              background: 'var(--color-primary-bg)',
              border: '1px solid var(--color-primary-border)',
              fontSize: 12,
              color: 'var(--color-primary-fg)',
              fontFamily: 'system-ui, -apple-system, sans-serif',
            }}>
              <span style={{ flex: 1, minWidth: 0 }}>
                {selectedTargets.length} selected
              </span>
              <button
                type="button"
                onClick={() => {
                  onCallUsers!(selectedTargets);
                  setSelectedUserIds(new Set());
                }}
                title={`Call ${selectedTargets.length} selected ${selectedTargets.length === 1 ? 'user' : 'users'}`}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  padding: '2px 8px',
                  border: 'none',
                  borderRadius: 4,
                  background: 'var(--color-primary)',
                  color: 'var(--color-text-inverse)',
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: 'pointer',
                  fontFamily: 'inherit',
                }}
              >
                📞 Call
              </button>
              <button
                type="button"
                onClick={() => setSelectedUserIds(new Set())}
                title="Clear selection"
                aria-label="Clear selection"
                style={{
                  width: 18,
                  height: 18,
                  border: 'none',
                  background: 'transparent',
                  color: 'var(--color-neutral)',
                  fontSize: 13,
                  lineHeight: 1,
                  cursor: 'pointer',
                  padding: 0,
                }}
              >
                {'✕'}
              </button>
            </div>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            {presenceUsers.map(user => {
              const name = (user.metadata.displayName as string | undefined) ?? user.clientId.slice(0, 8);
              // Compare by userId (cognitoSub) — stable across WS
              // reconnects. clientId is a per-WS UUID that changes every
              // time the library issues a new session, which caused the
              // self-row to flicker between `(you)` and `[checkbox + 📞]`
              // on each reconnect cycle. Fall back to clientId only when
              // metadata.userId is unset (legacy / anonymous sessions).
              const presenceUserId =
                (user.metadata.userId as string | undefined) ?? null;
              const isSelf = presenceUserId
                ? presenceUserId === userId
                : user.clientId === currentClientId;
              // Colour is hashed from the STABLE human id, never the per-WS
              // clientId — otherwise one person renders in a different colour
              // in every tab-row they own (audit 2026-08-25).
              const color = identityToColor(
                presenceColorKey(presenceUserId, name, user.clientId)
              );
              const initials = identityToInitials(name);
              // The presence service stores Cognito sub as metadata.userId
              // (auth-middleware writes it on connect). Required to target a
              // call invite at all of that user's tabs.
              const targetUserId =
                (user.metadata.userId as string | undefined) ?? null;
              // Don't surface 📞 for offline users — presence rows can briefly
              // include them after a disconnect heartbeat miss before the
              // gateway removes them, and we don't want to send invites that
              // won't reach anyone.
              const isReachable = user.status === 'online' || user.status === 'typing';
              const canCall = !isSelf && !!onCallUser && !!targetUserId && isReachable;
              const canSelect = !isSelf && selectionAvailable && !!targetUserId && isReachable;
              const isSelected = !!targetUserId && selectedUserIds.has(targetUserId);

              return (
                <div
                  key={user.clientId}
                  data-testid="presence-row"
                  data-presence-user-id={presenceUserId ?? ''}
                  data-presence-name={name}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    padding: '3px 0',
                    fontSize: 13,
                    color: isSelf ? 'var(--color-text-primary)' : 'var(--color-text-secondary)',
                    fontFamily: 'system-ui, -apple-system, sans-serif',
                  }}
                >
                  {canSelect && (
                    <input
                      type="checkbox"
                      checked={isSelected}
                      onChange={() => toggleSelected(targetUserId!)}
                      title={isSelected ? `Deselect ${name}` : `Select ${name} for group call`}
                      aria-label={`Select ${name} for group call`}
                      style={{
                        width: 13,
                        height: 13,
                        margin: 0,
                        cursor: 'pointer',
                        flexShrink: 0,
                      }}
                    />
                  )}
                  <span style={{
                    width: 22,
                    height: 22,
                    borderRadius: '50%',
                    background: color,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: 10,
                    fontWeight: 700,
                    color: '#fff',
                    flexShrink: 0,
                  }}>
                    {initials}
                  </span>
                  <span style={{ fontWeight: isSelf ? 600 : 400, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {name}{isSelf ? ' (you)' : ''}
                  </span>
                  {/* W10 — in-call dot. Pulses softly to draw the eye
                      without nagging. Sits in the existing call-button
                      slot so layout doesn't reflow when state flips. */}
                  {!isSelf && targetUserId && inCallUserIds?.has(targetUserId) && (
                    <span
                      title="In a call — click 📞 to join"
                      aria-label="In a call"
                      style={{
                        width: 8,
                        height: 8,
                        borderRadius: '50%',
                        background: 'var(--color-success)',
                        boxShadow: '0 0 0 2px rgba(34, 197, 94, 0.25)',
                        flexShrink: 0,
                        marginRight: 4,
                        animation: 'sidebar-incall-pulse 1.8s ease-in-out infinite',
                      }}
                    />
                  )}
                  {canCall && (
                    <button
                      type="button"
                      data-testid={`presence-call-${targetUserId}`}
                      onClick={() => onCallUser!(targetUserId!, name)}
                      title={targetUserId && inCallUserIds?.has(targetUserId) ? `Join ${name}'s call` : `Call ${name}`}
                      aria-label={targetUserId && inCallUserIds?.has(targetUserId) ? `Join ${name}'s call` : `Call ${name}`}
                      style={{
                        width: 22,
                        height: 22,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        border: 'none',
                        background: 'transparent',
                        borderRadius: 4,
                        cursor: 'pointer',
                        fontSize: 13,
                        color: 'var(--color-neutral)',
                        padding: 0,
                        flexShrink: 0,
                      }}
                      onMouseEnter={e => { (e.currentTarget as HTMLElement).style.background = 'var(--color-surface-emphasis)'; (e.currentTarget as HTMLElement).style.color = 'var(--color-text-primary)'; }}
                      onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = 'transparent'; (e.currentTarget as HTMLElement).style.color = 'var(--color-neutral)'; }}
                    >
                      📞
                    </button>
                  )}
                </div>
              );
            })}
            {presenceUsers.length === 0 && (
              <span style={{ fontSize: 12, color: 'var(--color-text-tertiary)', fontStyle: 'italic' }}>
                No users online
              </span>
            )}
          </div>
        </div>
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
