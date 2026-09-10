/**
 * One place that turns an activity event into English.
 *
 * There are two surfaces showing the same event stream — the document
 * ActivityFeed and the collapsed sidebar — and they had drifted into two
 * different, both-incomplete mappings. The sidebar's read `detail.title`,
 * which nothing publishes (every producer sends `documentTitle`), so its rows
 * rendered as a bare "Eve Thompson edited" with no object; and its catch-all
 * on `eventType.includes('doc')` described sharing, commenting and resolving
 * all as "edited". The feed described seven event types and printed the raw id
 * for the rest.
 *
 * Both now call `activityPhrase`, which returns the predicate only ("shared
 * "Roadmap" with #general"), so a caller can prefix the actor however it likes.
 */

/** "Ada", "Ada and Bo", "Ada, Bo and 2 others" — a list a person would say out loud. */
export function formatNames(value: unknown): string {
  const names = Array.isArray(value)
    ? value.filter((n): n is string => typeof n === 'string' && n.length > 0)
    : [];
  if (names.length === 0) return 'someone';
  if (names.length === 1) return names[0];
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names[0]}, ${names[1]} and ${names.length - 2} other${names.length === 3 ? '' : 's'}`;
}

import { explainErrorSummary } from './errorText';

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** Last-resort rendering: "doc.share_to_room" reads better as "share to room" than as an id. */
function humanize(eventType: string): string {
  const tail = eventType.includes('.') ? eventType.slice(eventType.indexOf('.') + 1) : eventType;
  return tail.replace(/[._]/g, ' ');
}

/**
 * The predicate half of an activity line — no actor, no trailing period.
 * `detail` is whatever the publisher attached; every field is treated as absent
 * until proven otherwise.
 */
export function activityPhrase(eventType: string, detail: Record<string, unknown> = {}): string {
  const title = str(detail.documentTitle);
  const docCtx = title ? ` in ${title}` : '';
  // Same title, but as the object of a verb rather than a place: "shared X", not "shared in X".
  const docName = title ? `"${title}"` : 'this document';

  switch (eventType) {
    // ---- documents ---------------------------------------------------------
    case 'doc.ack':
      return `acknowledged "${str(detail.itemText) || 'item'}"${docCtx}`;
    case 'doc.reject':
      return `rejected "${str(detail.itemText) || 'item'}"${docCtx}`;
    case 'doc.add_item':
      return `added task in "${str(detail.sectionTitle) || 'section'}"${docCtx}`;
    case 'doc.add_section':
      return `added new section${docCtx}`;
    case 'doc.edit_section':
      return `edited "${str(detail.sectionTitle) || 'section'}"${docCtx}`;
    case 'doc.remove_item':
      return `removed "${str(detail.itemText) || 'item'}"${docCtx}`;
    case 'doc.comment':
      return `commented: "${str(detail.text) || '...'}"${docCtx}`;
    case 'doc.mention':
      return `mentioned ${formatNames(detail.mentionedNames)}: "${str(detail.commentText) || '...'}"${docCtx}`;
    case 'doc.resolve_thread':
      return `resolved a comment thread${docCtx}`;
    case 'doc.unresolve_thread':
      return `reopened a comment thread${docCtx}`;
    case 'doc.share_to_room':
      return `shared ${docName} with ${str(detail.room) || 'a conversation'}`;
    case 'doc.canvas_converted': {
      const n = typeof detail.sectionsConverted === 'number' ? detail.sectionsConverted : 0;
      return `converted ${docName} to a canvas page${n ? ` (${n} section${n === 1 ? '' : 's'})` : ''}`;
    }
    case 'doc.lifecycle':
      return `${str(detail.action) || 'moved'}${docCtx}${detail.to ? ` → ${str(detail.to)}` : ''}`;

    // ---- pipelines (relayed via usePipelineActivityRelay) -------------------
    case 'pipeline.run.started': {
      const pid = str(detail.pipelineId);
      return pid ? `triggered pipeline ${pid}` : 'triggered a pipeline';
    }
    case 'pipeline.run.completed':
      return typeof detail.durationMs === 'number'
        ? `pipeline run completed in ${detail.durationMs}ms`
        : 'pipeline run completed';
    case 'pipeline.run.failed':
      // A recognised cause becomes a sentence; CLI stderr never reaches the rail raw.
      return `pipeline run failed: ${explainErrorSummary(str(detail.error) || null)}`;
    case 'pipeline.approval.requested':
      return 'approval requested';

    default:
      break;
  }

  // ---- presence / chat, which arrive under several namespaces --------------
  if (eventType.endsWith('.join')) return 'joined';
  if (eventType.endsWith('.leave')) return 'left';
  if (eventType.includes('reaction')) {
    const emoji = str(detail.emoji);
    return `reacted${emoji ? ` ${emoji}` : ''}`;
  }
  if (eventType.includes('chat')) {
    const text = str(detail.text);
    return text ? `said: "${text}"` : 'sent a message';
  }
  if (detail.description) return String(detail.description);
  return humanize(eventType);
}

/**
 * The raw failure text an event carries, for the lines that deserve it: a
 * failed pipeline run, a rejected approval, a transcription error. Empty for
 * everything else so a caller can append it only when there is something to say.
 */
export function activityFailureDetail(eventType: string, detail: Record<string, unknown> = {}): string | null {
  const failed = /(failed|error|rejected|denied|cancelled)/i.test(eventType) || detail.status === 'failed';
  if (!failed) return null;
  const candidates = [detail.error, detail.message, detail.reason, detail.errorMessage];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim()) return c.trim();
    if (c && typeof c === 'object' && typeof (c as { message?: unknown }).message === 'string') return String((c as { message: string }).message).trim();
  }
  return null;
}
