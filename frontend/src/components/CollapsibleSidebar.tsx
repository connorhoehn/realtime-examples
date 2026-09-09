// frontend/src/components/CollapsibleSidebar.tsx
//
// Collapsible sidebar with connection controls, channel/presence, activity feed,
// and recent documents. Replaces the static PresencePanel + DisconnectReconnect
// sidebar in AppLayout.

import { useState, useMemo } from 'react';
import { ConversationList } from '@connorhoehn/ui-components/social';
import { Button } from '@connorhoehn/ui-components';
import type { ActivityEvent } from '../hooks/useActivityBus';
import type { DocumentInfo } from '../hooks/useDocuments';
import { activityPhrase, activityFailureDetail } from './shared/activityText';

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

export interface PipelineSidebarEntry {
  id: string;
  name: string;
  status: 'draft' | 'published' | 'archived';
  updatedAt: string;
  icon?: string;
}

// Connection controls are NOT here. They live on the header's ConnectionPill,
// beside the state they act on; this sidebar is navigation.
export interface CollapsibleSidebarProps {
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
  currentChannel: string;
  /**
   * Channels with a call happening in them right now.
   *
   * Discovery, not decoration: the thread only posts a card once a call has
   * ENDED, so before this the only way to find one in progress was to already
   * be looking at the conversation it was in. For anything meant to be watched
   * by an audience that is the whole problem.
   */
  liveChannels?: ReadonlySet<string>;
  /**
   * Draw the Conversations section. Default true.
   *
   * False on a page that already lists conversations itself. `/social/chat`
   * renders its own rail — DMs first, unread badges, recency order, roving
   * focus — and the shell was drawing a second, poorer copy of the same
   * threads 260px to its left, in a different order and under different
   * names ("Rail Probe" here, `rail-probe` there). A reader cannot tell
   * whether those are the same room.
   *
   * A flag rather than empty `conversations`, because empty renders "Nobody
   * here yet" — a section announcing nothing, which is worse than no section.
   */
  showConversations?: boolean;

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

  // Calling is NOT here either — see the note above the ConversationList
  // below. CallPickerPopover, opened from the header, owns it.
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
  if (eventType.includes('mention')) return '@';
  if (eventType.includes('share')) return '\u21AA';        // share arrow
  if (eventType.includes('comment')) return '\u201C';      // quote
  if (eventType.includes('resolve')) return '\u2713';      // check
  if (eventType.includes('doc') || eventType.includes('edit')) return '\u270E'; // pencil
  if (eventType.includes('presence')) return '\u25CF';    // dot
  return '\u2022'; // bullet
}

function eventDescription(event: ActivityEvent): string {
  const who = event.displayName ?? event.userId?.slice(0, 8) ?? 'Someone';
  return `${who} ${activityPhrase(event.eventType, event.detail)}`;
}

/**
 * Hover text for a rail row. Rows are one line and ellipsised, so a title is
 * doing real work here even for ordinary events; for a failure it is also
 * where the producer's own words live now that the row leads with a sentence
 * (see errorText.ts for why the boundary is on this side).
 *
 * A native title, not a disclosure: these rows are 12px, nowrap, and there
 * are twenty of them. A toggle per row would cost more attention than the
 * detail is worth to the ~all readers who did not run the thing that failed.
 * The panel that HAS room — ActivityPanel — offers the disclosure instead.
 */
function eventTitle(event: ActivityEvent): string {
  const line = eventDescription(event);
  const raw = activityFailureDetail(event.eventType, event.detail);
  return raw ? `${line}\n\n${raw}` : line;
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
  onOpenConversation,
  conversations = [],
  showConversations = true,
  peopleNames,
  presenceUsers,
  currentChannel,
  liveChannels,
  activityEvents,
  userId,
  documents,
  onOpenDocument,
  pipelines,
  onOpenPipeline,
  onSeeAllPipelines,
  videoSlot,
}: CollapsibleSidebarProps) {
  ensureKeyframes();

  const recentEvents = useMemo(() => activityEvents.slice(0, 5), [activityEvents]);
  // Top-k, then expand in place. A sidebar is for reaching the thing you were
  // just working on; the full set has a page of its own.
  const [docsExpanded, setDocsExpanded] = useState(false);
  const recentDocs = useMemo(() => documents.slice(0, docsExpanded ? 50 : 5), [documents, docsExpanded]);
  const hiddenDocs = Math.max(0, Math.min(documents.length, 50) - recentDocs.length);
  const pipelineList = pipelines ?? [];
  const visiblePipelines = useMemo(() => pipelineList.slice(0, 12), [pipelineList]);
  const showPipelinesSection = pipelines !== undefined;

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
        live: liveChannels?.has(currentChannel) ?? false,
      },
    ];

    for (const c of conversations) {
      const peers = c.peers.filter((p) => p !== userId);
      if (peers.length === 0) continue;
      rows.push({
        live: liveChannels?.has(c.channel) ?? false,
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
  }, [currentChannel, presenceUsers, conversations, peopleNames, userId, liveChannels]);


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
      {showConversations && (
        <>
          <CollapsibleSection title="Conversations">
            <ConversationList
              items={sidebarConversations}
              activeChannel={currentChannel}
              onSelect={(id) => {
                const row = sidebarConversations.find((r) => r.channel === id);
                onOpenConversation?.(id, row?.kind === 'channel' ? 'channel' : 'dm');
              }}
              emptyLabel="Nobody here yet"
              maxVisible={5}
              data-testid="sidebar-conversations"
            />
          </CollapsibleSection>

          <hr style={separatorStyle} />
        </>
      )}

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
                }} title={eventTitle(event)}>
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
          {(hiddenDocs > 0 || docsExpanded) && (
            <Button
              variant="ghost"
              size="sm"
              aria-expanded={docsExpanded}
              onClick={() => setDocsExpanded((v) => !v)}
              data-testid="sidebar-documents-show-more"
            >
              {hiddenDocs > 0 ? `Show ${hiddenDocs} more` : 'Show less'}
            </Button>
          )}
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
