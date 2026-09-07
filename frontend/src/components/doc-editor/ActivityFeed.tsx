// frontend/src/components/doc-editor/ActivityFeed.tsx
//
// Live activity feed showing who did what in the document editor.
// Consumes ActivityEvent[] from useActivityBus and renders doc/social events.

import { useState } from 'react';
import type { Participant } from '../../types/document';
import type { ActivityEvent } from '../../hooks/useActivityBus';

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

interface ActivityFeedProps {
  events: ActivityEvent[];
  participants: Participant[];
}

// ---------------------------------------------------------------------------
// Styles
// ---------------------------------------------------------------------------

const containerStyle: React.CSSProperties = {
  background: 'var(--color-surface-panel, #f8fafc)',
  border: '1px solid var(--color-border, #e2e8f0)',
  borderRadius: 8,
  overflow: 'hidden',
};

const headerStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  padding: '8px 12px',
  background: 'var(--color-surface-hover, #f1f5f9)',
  borderBottom: '1px solid var(--color-border, #e2e8f0)',
  fontSize: 13,
  fontWeight: 600,
  color: 'var(--color-text-secondary, #334155)',
  cursor: 'pointer',
  userSelect: 'none',
};

const listStyle: React.CSSProperties = {
  maxHeight: 260,
  overflowY: 'auto',
  padding: '4px 0',
};

const entryStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'flex-start',
  gap: 8,
  padding: '6px 12px',
  fontSize: 12,
  lineHeight: 1.5,
  borderBottom: '1px solid var(--color-border-subtle, #f1f5f9)',
};

const avatarStyle = (color: string): React.CSSProperties => ({
  width: 22,
  height: 22,
  borderRadius: '50%',
  background: color,
  color: '#fff',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  fontSize: 9,
  fontWeight: 700,
  flexShrink: 0,
  marginTop: 1,
});

const timeStyle: React.CSSProperties = {
  fontSize: 10,
  color: 'var(--color-text-tertiary, #94a3b8)',
  whiteSpace: 'nowrap',
  marginLeft: 'auto',
  paddingLeft: 8,
  flexShrink: 0,
};

const presenceBarStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  padding: '6px 12px',
  borderBottom: '1px solid var(--color-border, #e2e8f0)',
  fontSize: 11,
  color: 'var(--color-text-secondary, #64748b)',
  flexWrap: 'wrap',
};

const presenceDotStyle = (_color: string): React.CSSProperties => ({
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  background: 'var(--color-surface, #fff)',
  border: '1px solid var(--color-border, #e2e8f0)',
  borderRadius: 12,
  padding: '2px 8px 2px 4px',
  fontSize: 11,
  fontWeight: 500,
  color: 'var(--color-text-secondary, #334155)',
});

const dotStyle = (color: string): React.CSSProperties => ({
  width: 8,
  height: 8,
  borderRadius: '50%',
  background: color,
  flexShrink: 0,
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Map event types to display icons */
function eventIcon(eventType: string): string {
  if (eventType === 'doc.ack') return '\u2705';
  if (eventType === 'doc.reject') return '\u274C';
  if (eventType === 'doc.add_item') return '\u2795';
  if (eventType === 'doc.add_section') return '\u2795';
  if (eventType === 'doc.edit_section') return '\u270F\uFE0F';
  if (eventType === 'doc.remove_item') return '\u2796';
  if (eventType === 'doc.comment') return '\u{1F4AC}';
  if (eventType === 'doc.mention') return '@';
  if (eventType === 'doc.resolve_thread') return '\u2714\uFE0F';
  if (eventType === 'doc.unresolve_thread') return '\u21A9\uFE0F';
  if (eventType === 'doc.share_to_room') return '\u{1F4E4}';
  if (eventType === 'doc.canvas_converted') return '\u{1F4C4}';
  if (eventType === 'doc.lifecycle') return '\u{1F3F7}\uFE0F';
  if (eventType.endsWith('.join')) return '\u{1F7E2}';
  if (eventType.endsWith('.leave')) return '\u{1F534}';
  if (eventType.startsWith('social.')) return '\u{1F4AC}';
  // Pipeline run-lifecycle events (relayed via usePipelineActivityRelay)
  if (eventType === 'pipeline.run.started') return '\u25b6';
  if (eventType === 'pipeline.run.completed') return '\u2713';
  if (eventType === 'pipeline.run.failed') return '\u2715';
  if (eventType === 'pipeline.approval.requested') return '\u270b';
  return '\u2022';
}

/** "Ada", "Ada and Bo", "Ada, Bo and 2 others" \u2014 a list a person would say out loud. */
function formatNames(value: unknown): string {
  const names = Array.isArray(value) ? value.filter((n): n is string => typeof n === 'string' && n.length > 0) : [];
  if (names.length === 0) return 'someone';
  if (names.length === 1) return names[0];
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names[0]}, ${names[1]} and ${names.length - 2} other${names.length === 3 ? '' : 's'}`;
}

/** Map event type + detail to human-readable description */
function eventDescription(eventType: string, detail: Record<string, unknown>): string {
  const docCtx = detail.documentTitle ? ` in ${detail.documentTitle}` : '';
  // Same title, but as the object of a verb rather than a place: "shared X", not "shared in X".
  const docName = detail.documentTitle ? `"${detail.documentTitle}"` : 'this document';
  switch (eventType) {
    case 'doc.ack':
      return `acknowledged "${(detail.itemText as string) || 'item'}"${docCtx}`;
    case 'doc.reject':
      return `rejected "${(detail.itemText as string) || 'item'}"${docCtx}`;
    case 'doc.add_item':
      return `added task in "${(detail.sectionTitle as string) || 'section'}"${docCtx}`;
    case 'doc.add_section':
      return `added new section${docCtx}`;
    case 'doc.edit_section':
      return `edited "${(detail.sectionTitle as string) || 'section'}"${docCtx}`;
    case 'doc.remove_item':
      return `removed "${(detail.itemText as string) || 'item'}"${docCtx}`;
    case 'doc.comment':
      return `commented: "${(detail.text as string) || '...'}"${docCtx}`;
    case 'doc.mention':
      return `mentioned ${formatNames(detail.mentionedNames)}: "${(detail.commentText as string) || '...'}"${docCtx}`;
    case 'doc.resolve_thread':
      return `resolved a comment thread${docCtx}`;
    case 'doc.unresolve_thread':
      return `reopened a comment thread${docCtx}`;
    case 'doc.share_to_room':
      return `shared ${docName} with ${(detail.room as string) || 'a conversation'}`;
    case 'doc.canvas_converted': {
      const n = typeof detail.sectionsConverted === 'number' ? detail.sectionsConverted : 0;
      return `converted ${docName} to a canvas page${n ? ` (${n} section${n === 1 ? '' : 's'})` : ''}`;
    }
    case 'doc.lifecycle':
      return `${(detail.action as string) || 'moved'}${docCtx}${detail.to ? ` \u2192 ${detail.to}` : ''}`;
    // Pipeline run-lifecycle events (relayed via usePipelineActivityRelay)
    case 'pipeline.run.started': {
      const pid = (detail.pipelineId as string) ?? '';
      return pid ? `triggered pipeline ${pid}` : 'triggered a pipeline';
    }
    case 'pipeline.run.completed':
      return typeof detail.durationMs === 'number'
        ? `pipeline run completed in ${detail.durationMs}ms`
        : 'pipeline run completed';
    case 'pipeline.run.failed':
      return `pipeline run failed: ${(detail.error as string) ?? 'unknown error'}`;
    case 'pipeline.approval.requested':
      return 'approval requested';
    default:
      // For social.* or unknown events, use detail.description if available
      if (detail.description) return String(detail.description);
      return eventType;
  }
}

function getInitials(name: string): string {
  return name.split(' ').map(w => w[0] ?? '').join('').toUpperCase().slice(0, 2);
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
    <div style={containerStyle}>
      <div style={headerStyle} onClick={() => setCollapsed(v => !v)}>
        <span>Activity {events.length > 0 && `(${events.length})`}</span>
        <span style={{ fontSize: 11, fontWeight: 400, color: 'var(--color-text-tertiary, #94a3b8)' }}>
          {collapsed ? '\u25B6' : '\u25BC'}
        </span>
      </div>

      {!collapsed && (
        <>
          {/* Active participants bar */}
          {participants.length > 0 && (
            <div style={presenceBarStyle}>
              <span style={{ fontWeight: 600 }}>Active:</span>
              {participants.map(p => (
                <span key={p.clientId} style={presenceDotStyle(p.color)}>
                  <span style={dotStyle(p.color)} />
                  {p.displayName} ({modeLabel(p.mode)})
                </span>
              ))}
            </div>
          )}

          {/* Feed entries */}
          <div style={listStyle}>
            {events.length === 0 ? (
              <div style={{ padding: '16px 12px', textAlign: 'center', color: 'var(--color-text-tertiary, #94a3b8)', fontSize: 12 }}>
                No activity yet. Actions like acknowledging tasks will appear here.
              </div>
            ) : (
              events.map(event => (
                <div key={event.id} style={entryStyle}>
                  <div style={avatarStyle(event.color || '#94a3b8')}>
                    {getInitials(event.displayName || 'Unknown')}
                  </div>
                  <div>
                    <span style={{ fontWeight: 600, color: 'var(--color-text-secondary, #334155)' }}>{event.displayName || 'Unknown'}</span>
                    {' '}
                    <span style={{ color: 'var(--color-text-secondary, #64748b)' }}>
                      {eventIcon(event.eventType)} {eventDescription(event.eventType, event.detail)}
                    </span>
                  </div>
                  <span style={timeStyle}>{formatTime(event.timestamp)}</span>
                </div>
              ))
            )}
          </div>
        </>
      )}
    </div>
  );
}
