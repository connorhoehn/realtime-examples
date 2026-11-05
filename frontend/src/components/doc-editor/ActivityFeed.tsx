// frontend/src/components/doc-editor/ActivityFeed.tsx
//
// Live activity feed showing who did what in the document editor.
// Consumes ActivityEvent[] from useActivityBus and renders doc/social events.
//
// Styling: `Card`/`Stack`/`Inline`/`Avatar`/`EmptyState` composites from
// ui-components plus Tailwind v4 token classes — no inline `style={{...}}`.
//
// The library ships its own `ActivityFeed` (`@connorhoehn/ui-components/doc-editor`)
// with the same `{ events, participants }` shape, but it hardcodes a
// narrower phrase mapping (no doc.mention / doc.resolve_thread /
// doc.unresolve_thread / doc.share_to_room / doc.canvas_converted /
// doc.lifecycle / reaction / chat handling, and no `explainErrorSummary`
// for failed pipeline runs — see `activityPhrase` in
// `../shared/activityText.ts`) and takes no render override, so adopting
// it would silently downgrade every one of those event types to a raw
// id or a generic "description" fallback. Kept the richer phrase/icon
// logic here and swapped only the DOM for composites.

import { useState } from 'react';
import { Avatar, Button, Card, EmptyState, Inline } from '@connorhoehn/ui-components/shared';
import type { Participant } from '../../types/document';
import type { ActivityEvent } from '../../hooks/useActivityBus';
import { activityPhrase } from '../shared/activityText';

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

interface ActivityFeedProps {
  events: ActivityEvent[];
  participants: Participant[];
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Map event types to display icons */
function eventIcon(eventType: string): string {
  if (eventType === 'doc.ack') return '✅';
  if (eventType === 'doc.reject') return '❌';
  if (eventType === 'doc.add_item') return '➕';
  if (eventType === 'doc.add_section') return '➕';
  if (eventType === 'doc.edit_section') return '✏️';
  if (eventType === 'doc.remove_item') return '➖';
  if (eventType === 'doc.comment') return '\u{1F4AC}';
  if (eventType === 'doc.mention') return '@';
  if (eventType === 'doc.resolve_thread') return '✔️';
  if (eventType === 'doc.unresolve_thread') return '↩️';
  if (eventType === 'doc.share_to_room') return '\u{1F4E4}';
  if (eventType === 'doc.canvas_converted') return '\u{1F4C4}';
  if (eventType === 'doc.lifecycle') return '\u{1F3F7}️';
  if (eventType.endsWith('.join')) return '\u{1F7E2}';
  if (eventType.endsWith('.leave')) return '\u{1F534}';
  if (eventType.startsWith('social.')) return '\u{1F4AC}';
  // Pipeline run-lifecycle events (relayed via usePipelineActivityRelay)
  if (eventType === 'pipeline.run.started') return '▶';
  if (eventType === 'pipeline.run.completed') return '✓';
  if (eventType === 'pipeline.run.failed') return '✕';
  if (eventType === 'pipeline.approval.requested') return '✋';
  return '•';
}

function formatTime(ts: string): string {
  try {
    const d = new Date(ts);
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return '';
  }
}
function modeLabel(mode: Participant['mode']): string {
  switch (mode) {
    case 'editor': return 'editing';
    case 'reviewer': return 'reviewing';
    case 'reader': return 'reading';
    default: return 'online';
  }
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export default function ActivityFeed({ events, participants }: ActivityFeedProps) {
  const [collapsed, setCollapsed] = useState(false);

  return (
    <Card padding="none" className="overflow-hidden" data-testid="doc-activity-feed">
      <Button
        type="button"
        variant="ghost"
        fullWidth
        aria-expanded={!collapsed}
        onClick={() => setCollapsed(v => !v)}
        className="justify-between rounded-none border-b border-border bg-surface-hover px-3 py-2 text-left text-sm font-semibold text-text-secondary"
      >
        <span>Activity {events.length > 0 && `(${events.length})`}</span>
        <span className="text-xs font-normal text-text-tertiary">{collapsed ? '▶' : '▼'}</span>
      </Button>

      {!collapsed && (
        <>
          {/* Active participants bar */}
          {participants.length > 0 && (
            <Inline gap="sm" wrap align="center" className="border-b border-border px-3 py-1.5 text-xs text-text-secondary">
              <span className="font-semibold">Active:</span>
              {participants.map(p => (
                <Inline
                  key={p.clientId}
                  gap="xs"
                  align="center"
                  className="rounded-full border border-border bg-surface px-2 py-0.5 text-xs font-medium text-text-secondary"
                >
                  <Avatar name={p.displayName} color={p.color} size={14} />
                  <span>{p.displayName} ({modeLabel(p.mode)})</span>
                </Inline>
              ))}
            </Inline>
          )}

          {/* Feed entries */}
          <div className="max-h-64 overflow-y-auto py-1">
            {events.length === 0 ? (
              <EmptyState
                size="sm"
                title="No activity yet"
                body="Actions like acknowledging tasks will appear here."
              />
            ) : (
              events.map(event => (
                <Inline
                  key={event.id}
                  gap="sm"
                  align="start"
                  className="border-b border-border-subtle px-3 py-1.5 text-xs leading-normal"
                >
                  <Avatar name={event.displayName || 'Unknown'} color={event.color} size={22} />
                  <div>
                    <span className="font-semibold text-text-secondary">{event.displayName || 'Unknown'}</span>
                    {' '}
                    <span className="text-text-secondary">
                      {eventIcon(event.eventType)} {activityPhrase(event.eventType, event.detail)}
                    </span>
                  </div>
                  <span className="ml-auto shrink-0 whitespace-nowrap pl-2 text-[10px] text-text-tertiary">
                    {formatTime(event.timestamp)}
                  </span>
                </Inline>
              ))
            )}
          </div>
        </>
      )}
    </Card>
  );
}
