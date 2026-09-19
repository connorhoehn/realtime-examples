// frontend/src/components/CollapsibleSidebar.tsx
//
// Collapsible sidebar with connection controls, channel/presence, activity feed,
// and recent documents. Replaces the static PresencePanel + DisconnectReconnect
// sidebar in AppLayout.

import { useState, useMemo } from 'react';
import { isDmChatChannel } from '../lib/dmChannel';
import { ConversationList } from '@connorhoehn/ui-components/social';
import { Button, Chip, CollapsibleSection, SidebarRow } from '@connorhoehn/ui-components';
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
      // The index also includes channel traffic. Only DM entries belong in
      // this peer list; the current channel already has its own row above.
      if (!isDmChatChannel(c.channel)) continue;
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
    <div data-testid="collapsible-sidebar" className="flex flex-col gap-2">
      {showConversations && (
        <CollapsibleSection title="Conversations" defaultOpen data-testid="sidebar-section-conversations">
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
      )}

      <CollapsibleSection title="Activity" defaultOpen data-testid="sidebar-section-activity">
        <div className="flex flex-col gap-0.5 pb-1">
          {recentEvents.length === 0 && (
            <p className="m-0 px-2 py-1 text-xs italic text-text-tertiary">No recent activity</p>
          )}
          {recentEvents.map((event) => {
            const isMention = isMentionEvent(event, userId);
            return (
              <SidebarRow
                key={event.id}
                icon={<span aria-hidden="true">{eventIcon(event.eventType)}</span>}
                label={<span title={eventTitle(event)}>{eventDescription(event)}</span>}
                trailing={<span className="font-mono text-[10px] text-text-tertiary">{relativeTime(event.timestamp)}</span>}
                className={isMention ? 'bg-info-bg' : undefined}
                dataAttrs={{ 'data-mention': isMention ? 'true' : undefined }}
              />
            );
          })}
        </div>
      </CollapsibleSection>

      <CollapsibleSection title="Documents" defaultOpen data-testid="sidebar-section-documents">
        <div className="flex flex-col gap-0.5 pb-1">
          {recentDocs.length === 0 && (
            <p className="m-0 px-2 py-1 text-xs italic text-text-tertiary">No documents</p>
          )}
          {recentDocs.map((doc) => (
            <SidebarRow
              key={doc.id}
              label={doc.title}
              trailing={<span className="font-mono text-[10px] text-text-tertiary">{relativeTime(doc.updatedAt ?? doc.createdAt)}</span>}
              onClick={() => onOpenDocument(doc.id)}
              data-testid={`sidebar-document-${doc.id}`}
            />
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

      {showPipelinesSection && (
        <CollapsibleSection
          title="Pipelines"
          defaultOpen
          badge={pipelineList.length > 0 ? <Chip size="xs" tone="neutral">{pipelineList.length}</Chip> : undefined}
          data-testid="sidebar-section-pipelines"
        >
          <div className="flex flex-col gap-0.5 pb-1">
            {pipelineList.length === 0 && (
              <div className="flex items-center justify-between px-2 py-1">
                <span className="text-xs italic text-text-tertiary">No pipelines yet</span>
                {onSeeAllPipelines && (
                  <Button variant="ghost" size="sm" onClick={onSeeAllPipelines} data-testid="sidebar-pipelines-new">+ New</Button>
                )}
              </div>
            )}
            {visiblePipelines.map((p) => (
              <SidebarRow
                key={p.id}
                icon={<span aria-hidden="true">{p.icon ?? '\u{1F500}'}</span>}
                label={p.name}
                trailing={<Chip size="xs" tone={p.status === 'published' ? 'success' : 'warning'}>{p.status}</Chip>}
                onClick={() => onOpenPipeline?.(p.id)}
                data-testid={`sidebar-pipeline-${p.id}`}
              />
            ))}
            {pipelineList.length > 12 && onSeeAllPipelines && (
              <Button variant="ghost" size="sm" onClick={onSeeAllPipelines} data-testid="sidebar-pipelines-see-all">
                See all pipelines {'\u2192'}
              </Button>
            )}
          </div>
        </CollapsibleSection>
      )}

      {videoSlot && (
        <CollapsibleSection title="Video" defaultOpen data-testid="sidebar-section-video">
          {videoSlot}
        </CollapsibleSection>
      )}
    </div>
  );
}
