// frontend/src/components/BigBrotherPanel.tsx
//
// "Big Brother" monitoring dashboard panel — shows room stats, online users,
// and a real-time scrolling event feed for monitoring simulation runs.
// Wired as a switchable tab in AppLayout alongside existing panels.

import type { CSSProperties } from 'react';
import {
  Card,
  Chip,
  EmptyState,
  Inline,
  KPIGrid,
  LogStream,
  SectionLabel,
  Stack,
  StatCard,
  StatusDot,
  Table,
  TableBody,
  TableRow,
  TableTd,
  TableTh,
  TableHead,
  type LogLine,
} from '@connorhoehn/ui-components/shared';
import type { RoomItem } from '../hooks/useRooms';
import type { ActivityEvent } from '../hooks/useActivityBus';
import { usePresenceContext } from '../contexts/PresenceContext';

export interface BigBrotherPanelProps {
  rooms: RoomItem[];
  activityEvents: ActivityEvent[];
  activityIsLive: boolean;
}

// ---------------------------------------------------------------------------
// Event type display mapping
// ---------------------------------------------------------------------------

function formatActivity(event: ActivityEvent): { icon: string; text: string } {
  const d = event.detail;
  switch (event.eventType) {
    // Social events
    case 'social.room.join':
      return { icon: '🚪', text: `Joined room ${(d.roomId as string)?.slice(0, 8) ?? ''}` };
    case 'social.room.leave':
      return { icon: '🚪', text: `Left room ${(d.roomId as string)?.slice(0, 8) ?? ''}` };
    case 'social.follow':
      return { icon: '👥', text: `Followed @${(d.followeeId as string)?.slice(0, 8) ?? ''}` };
    case 'social.unfollow':
      return { icon: '👥', text: `Unfollowed @${(d.followeeId as string)?.slice(0, 8) ?? ''}` };
    case 'social.like':
      return { icon: '❤️', text: `Liked ${(d.contentId as string)?.slice(0, 8) ?? 'content'}` };
    case 'social.reaction':
      return { icon: (d.emoji as string) ?? '😀', text: `Reacted to ${(d.contentId as string)?.slice(0, 8) ?? 'content'}` };
    case 'social.post.created':
      return { icon: '📝', text: `Posted in room ${(d.roomId as string)?.slice(0, 8) ?? ''}` };
    case 'social.comment.created':
      return { icon: '💬', text: `Commented in room ${(d.roomId as string)?.slice(0, 8) ?? ''}` };
    // Document editor events
    case 'doc.ack':
      return { icon: '✅', text: `Acknowledged ${(d.itemText as string) ?? 'item'}` };
    case 'doc.reject':
      return { icon: '❌', text: `Rejected ${(d.itemText as string) ?? 'item'}` };
    case 'doc.add_item':
      return { icon: '➕', text: `Added task in ${(d.sectionTitle as string) ?? 'section'}` };
    case 'doc.add_section':
      return { icon: '📁', text: 'Added new section' };
    case 'doc.edit_section':
      return { icon: '✏️', text: 'Edited section' };
    // Pipeline run-lifecycle events (relayed via usePipelineActivityRelay)
    case 'pipeline.run.started': {
      const pid = (d.pipelineId as string) ?? '';
      return { icon: '▶', text: pid ? `Triggered pipeline ${pid}` : 'Triggered pipeline' };
    }
    case 'pipeline.run.completed':
      return {
        icon: '✓',
        text:
          typeof d.durationMs === 'number'
            ? `Pipeline run completed in ${d.durationMs}ms`
            : 'Pipeline run completed',
      };
    case 'pipeline.run.failed':
      return {
        icon: '✕',
        text: `Pipeline run failed: ${(d.error as string) ?? 'unknown error'}`,
      };
    case 'pipeline.approval.requested':
      return { icon: '✋', text: 'Approval requested' };
    default:
      return { icon: 'ℹ️', text: event.eventType };
  }
}

// ---------------------------------------------------------------------------
// Relative time helper
// ---------------------------------------------------------------------------

function relativeTime(ts: string): string {
  const diff = Date.now() - new Date(ts).getTime();
  const seconds = Math.floor(diff / 1000);
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  return ts.slice(0, 10);
}

// ---------------------------------------------------------------------------
// Event feed line builder
// ---------------------------------------------------------------------------

function buildEventLine(event: ActivityEvent): LogLine {
  const { icon, text } = formatActivity(event);
  const nameColorStyle = event.displayName
    ? ({ '--event-name-color': event.color ?? '#6366f1' } as CSSProperties)
    : undefined;
  return {
    id: event.id,
    timestamp: relativeTime(event.timestamp),
    message: (
      <Inline as="span" gap="xs" wrap={false}>
        <span className="inline-block w-6 shrink-0 text-center" aria-hidden="true">
          {icon}
        </span>
        <span className="flex-1 text-text-secondary">
          {event.displayName && (
            <span
              style={nameColorStyle}
              className="mr-1 font-semibold text-[var(--event-name-color)]"
            >
              {event.displayName}
            </span>
          )}
          {text}
        </span>
      </Inline>
    ),
  };
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function BigBrotherPanel({
  rooms,
  activityEvents,
  activityIsLive: isLive,
}: BigBrotherPanelProps) {
  const { presenceUsers } = usePresenceContext();

  return (
    <Stack gap="lg">
      {/* Top stats bar */}
      <KPIGrid columns={3} data-testid="bigbrother-stats">
        <StatCard
          label="Online"
          value={
            <Inline as="span" gap="xs" align="center">
              <StatusDot color="var(--color-success)" />
              {presenceUsers.length}
            </Inline>
          }
        />
        <StatCard label="Rooms" value={rooms.length} />
        <StatCard label="Events" value={activityEvents.length} />
      </KPIGrid>

      {/* Split panel layout */}
      <div className="grid grid-cols-[280px_1fr] gap-4">
        {/* Left column -- Room Stats */}
        <Card padding="sm">
          <Inline gap="sm" align="center" className="mb-3">
            <SectionLabel>Rooms</SectionLabel>
            <Chip size="xs">{rooms.length}</Chip>
          </Inline>
          {rooms.length === 0 ? (
            <EmptyState size="sm" title="No rooms yet" />
          ) : (
            <Table>
              <TableHead>
                <TableRow>
                  <TableTh>Name</TableTh>
                  <TableTh>Type</TableTh>
                  <TableTh>Created</TableTh>
                </TableRow>
              </TableHead>
              <TableBody>
                {rooms.map(room => (
                  <TableRow key={room.roomId}>
                    <TableTd className="font-medium">{room.name}</TableTd>
                    <TableTd>
                      <Chip size="xs" uppercase>
                        {room.type}
                      </Chip>
                    </TableTd>
                    <TableTd className="text-xs text-text-tertiary">
                      {room.createdAt?.slice(0, 10)}
                    </TableTd>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </Card>

        {/* Right column -- Live Event Feed */}
        <LogStream
          title="Live Events"
          lines={activityEvents.map(buildEventLine)}
          showLevel={false}
          showSource={false}
          tone="surface"
          maxHeight="400px"
          emptyMessage="No events yet -- run a simulation to see activity here"
          headerSlot={
            <Inline gap="sm" align="center">
              <span className="text-[10px] text-text-tertiary">
                {activityEvents.length} {activityEvents.length === 1 ? 'event' : 'events'}
              </span>
              {isLive && <StatusDot color="var(--color-success)" pulse label="Live" />}
            </Inline>
          }
        />
      </div>
    </Stack>
  );
}
