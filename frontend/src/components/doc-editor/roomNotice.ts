// Which things that happen IN a document the document's room should hear
// about, and how they read once they get there.
//
// ## The gap this closes
//
// The document→room link was one-way. A page could be pushed into a room
// ("Share to #room", the ⋯ destinations) and it could READ the room back
// (DocumentChatPanel). What it could not do was TELL the room anything: you
// could comment on a paragraph, @-mention someone, reopen a settled thread or
// finalize the whole document, and the people in #design who were discussing
// that exact page heard nothing. They had to open it to find out.
//
// The events already existed — `activityPublish` has emitted them for as long
// as the sidebar activity feed has rendered them. They just never left the
// page.
//
// ## Why this is an ALLOW-LIST and not a relay
//
// "Forward the activity feed to the room" is the obvious implementation and
// the wrong one. The activity feed is a debug-adjacent surface: it is fine for
// it to carry a line every time somebody adds a checklist item, because
// nobody is notified by it and it lives inside the page you already have
// open. A room is the opposite — it is where people are interrupted. A room
// that receives an entry per task tick is a room that gets muted, and a muted
// room means the ONE notice that mattered (a mention naming you) is not read
// either. So the volume ceiling is the feature, and the list below is
// deliberately short.
//
// What is relayed, and why each earns an interruption:
//
//   doc.mention          Names a specific person. The whole point of an
//                        @-mention is that it finds someone who is not
//                        looking at the document, and until now it reached
//                        exactly the surface they were already on.
//   doc.comment          Somebody said something about the page. This is the
//                        substance of the conversation the room is having
//                        anyway, just currently trapped in a margin.
//   doc.unresolve_thread Reopening a settled thread is new information —
//                        somebody disagrees with a closed decision. Rare by
//                        nature, so it cannot become noise.
//   doc.lifecycle        Submitted / approved / changes requested /
//                        finalized. The document's state changing is a fact
//                        about the team's work, not about the page.
//
// What is NOT relayed, and why:
//
//   doc.resolve_thread   The end of a discussion the room already heard the
//                        start of. Relaying it doubles every thread's volume
//                        to say "that's settled" — which is what an absence
//                        of further comments already says. Reopening is
//                        relayed because it is a reversal; resolving is the
//                        expected ending.
//   doc.review_*         Per-SECTION review verdicts. A twelve-section
//                        document approved section by section is twelve
//                        messages describing one act of reviewing. The
//                        room-worthy summary of that act is the `doc.lifecycle`
//                        transition it ends in, which IS relayed.
//   doc.add_item         A checklist row inside a section. Task-level churn:
//                        high frequency, low meaning to anyone not in the
//                        document. This is exactly the event whose relay
//                        would get the channel muted.
//   doc.canvas_converted A storage-format migration. Invisible to readers and
//                        interesting only to whoever pressed the button.
//   doc.share_to_room    MUST NOT be relayed. The share has already posted
//                        its card into this very channel — that is what
//                        sharing IS. A notice on top of it posts the same
//                        fact twice, in the same thread, seconds apart.
//
// ## Why these are notices, not chat
//
// Every notice carries `metadata.system: true`, which is the existing
// convention ChatPanel reads (`ConversationSurface`: `metadata?.system ===
// true` suppresses the reply and pin controls while leaving reactions
// alone). That behaviour is the point rather than a detail: a machine-written
// line is not a thing you quote-reply to or pin as a decision, but a 👍 on
// "finalized the plan" is a completely reasonable thing for a person to want
// to do.

/** What a notice needs to know about the page it is describing. */
export interface RoomNoticeContext {
  documentId: string;
  /** Absolute — the recipient may open it from anywhere. */
  documentUrl: string;
  /** Falls back to "this document" when the CRDT has not synced a title yet. */
  documentTitle: string;
}

/** One composed notice, ready to be posted as a chat message. */
export interface RoomNotice {
  /** The event that produced it, for the supersede rule below. */
  eventType: string;
  /** The section it concerns, or null — also used by the supersede rule. */
  sectionId: string | null;
  /** Message body. Within the gateway's 1000-character limit. */
  text: string;
  /**
   * Identity of the underlying FACT, not of this attempt. Two notices with
   * the same key describe the same thing happening once, so only the first
   * is posted.
   */
  key: string;
}

// ---------------------------------------------------------------------------
// Wire limits — mirrored from the gateway (realtime-modules ChatService:
// DEFAULT_MAX_MESSAGE_LENGTH). Over it is a server-side rejection, i.e. a
// notice that silently does not appear.
// ---------------------------------------------------------------------------

const MAX_MESSAGE_LENGTH = 1000;

/** A title long enough to bury the verb is a title nobody reads anyway. */
const MAX_TITLE = 80;

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

function clampTitle(title: string): string {
  const t = title.trim();
  if (!t) return '';
  return t.length > MAX_TITLE ? `${t.slice(0, MAX_TITLE - 1)}…` : t;
}

/**
 * The document as the object of a verb: `"Q3 Launch Plan"`, or an honest
 * placeholder before the CRDT has told us the title.
 */
function docName(ctx: RoomNoticeContext): string {
  const t = clampTitle(ctx.documentTitle);
  return t ? `“${t}”` : 'this document';
}

/** A quoted excerpt, or nothing. Publishers already clip these to 50-80 chars. */
function excerpt(value: unknown): string {
  const t = str(value).trim();
  if (!t) return '';
  return ` — “${t}”`;
}

/**
 * "Ada", "Ada and Bo", "Ada, Bo and 2 others".
 *
 * Deliberately a local copy of the shape `components/shared/activityText`
 * uses rather than an import: that module renders the SIDEBAR's phrasing and
 * is owned elsewhere, and a room notice reading differently from a sidebar row
 * is fine — reading differently by accident, because a shared helper was
 * retuned for the other surface, is not.
 */
export function formatMentionNames(value: unknown): string {
  const names = Array.isArray(value)
    ? value.filter((n): n is string => typeof n === 'string' && n.length > 0)
    : [];
  if (names.length === 0) return 'someone';
  if (names.length === 1) return names[0];
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names[0]}, ${names[1]} and ${names.length - 2} other${names.length === 3 ? '' : 's'}`;
}

/**
 * Lifecycle transitions in the words a person would use.
 *
 * `action` is the verb the server accepted, and the fallback names the target
 * state rather than printing the raw action id — a new action added upstream
 * should read as clumsy English, never as an identifier leaking into a room.
 */
function lifecyclePhrase(detail: Record<string, unknown>, name: string): string {
  switch (str(detail.action)) {
    case 'submit_for_review': return `submitted ${name} for review`;
    case 'withdraw':          return `withdrew ${name} from review`;
    case 'approve':           return `approved ${name}`;
    case 'request_changes':   return `requested changes on ${name}`;
    case 'revise':            return `started revising ${name}`;
    case 'reopen':            return `reopened ${name}`;
    case 'finalize':          return `finalized ${name}`;
    default: {
      const to = str(detail.to);
      return to ? `moved ${name} to ${to}` : `updated ${name}`;
    }
  }
}

/**
 * The body. Icon, then the predicate, then the link on its own line.
 *
 * No actor name in the text: the notice is posted BY the person who did the
 * thing and carries their `displayName`, so the thread already renders "Ada"
 * above it. Repeating it would give every row "Ada — Ada commented on…", which
 * is the same mistake as a heading that restates its own panel title.
 *
 * The link is not decoration. A notice that tells a room something changed and
 * gives it no way in has moved the problem rather than solved it.
 */
function composeBody(icon: string, phrase: string, url: string): string {
  const suffix = `\n${url}`;
  const lead = `${icon} `;
  // `lead.length`, never a hand-counted 2 — every one of these icons is a
  // surrogate pair or carries a variation selector, so the lead is 2-3 UTF-16
  // units and the gateway counts the same units. Miscounting here is how a
  // long title produces a 1001-character body that is rejected on the wire
  // while the UI reports nothing at all.
  const room = MAX_MESSAGE_LENGTH - suffix.length - lead.length;
  const clamped = phrase.length > room ? `${phrase.slice(0, Math.max(room - 1, 1))}…` : phrase;
  return `${lead}${clamped}${suffix}`;
}

/**
 * The metadata a notice rides with.
 *
 * Four small keys against the gateway's budget of 20 keys / 4096 serialized
 * bytes (`validateMetadata`), which attachments can already exhaust on their
 * own — so this stays deliberately flat and short. `system` is the one the
 * renderer reads; the rest is so a future consumer (a room's document rail, a
 * notification preview) can act on the fact rather than re-parse the sentence.
 */
export function roomNoticeMetadata(
  notice: RoomNotice,
  ctx: RoomNoticeContext,
  displayName: string,
): Record<string, unknown> {
  return {
    // The convention. ChatPanel refuses reply and pin on this, keeps reactions.
    system: true,
    // Who did it — this is what names the row in the transcript.
    ...(displayName ? { displayName } : {}),
    docNotice: {
      event: notice.eventType,
      documentId: ctx.documentId,
      title: clampTitle(ctx.documentTitle),
      url: ctx.documentUrl,
    },
    // The fact's identity, on the wire. Nothing reads it today; it is what a
    // second producer would need in order to collapse a duplicate.
    noticeKey: notice.key,
  };
}

/**
 * The one decision function: an activity event in, a room notice or null out.
 *
 * Null is the common answer and is not an error — most of what a document
 * publishes is for the page's own feed.
 */
export function roomNoticeFor(
  eventType: string,
  detail: Record<string, unknown>,
  ctx: RoomNoticeContext,
): RoomNotice | null {
  const name = docName(ctx);
  const url = ctx.documentUrl;
  const sectionId = str(detail.sectionId) || null;

  switch (eventType) {
    case 'doc.mention': {
      const who = formatMentionNames(detail.mentionedNames);
      const where = clampTitle(str(detail.sectionTitle));
      const phrase = `mentioned ${who} on ${name}${where ? ` (${where})` : ''}${excerpt(detail.commentText)}`;
      return {
        eventType,
        sectionId,
        text: composeBody('@', phrase, url),
        // The names are part of the identity: two mentions of different people
        // in one comment are one publish, but a re-publish naming somebody
        // else is a different fact.
        key: `doc.mention|${sectionId ?? ''}|${formatMentionNames(detail.mentionedNames)}|${str(detail.commentText)}`,
      };
    }

    case 'doc.comment': {
      const phrase = `commented on ${name}${excerpt(detail.text)}`;
      return {
        eventType,
        sectionId,
        text: composeBody('💬', phrase, url),
        key: `doc.comment|${sectionId ?? ''}|${str(detail.text)}`,
      };
    }

    case 'doc.unresolve_thread': {
      const phrase = `reopened a comment thread on ${name}`;
      return {
        eventType,
        sectionId,
        text: composeBody('↩️', phrase, url),
        key: `doc.unresolve_thread|${sectionId ?? ''}|${str(detail.commentId)}`,
      };
    }

    case 'doc.lifecycle': {
      return {
        eventType,
        sectionId: null,
        text: composeBody('🏷️', lifecyclePhrase(detail, name), url),
        // from→to as well as the action: `revise` from two different states is
        // two different transitions, and a retry of the same one is not.
        key: `doc.lifecycle|${str(detail.action)}|${str(detail.from)}|${str(detail.to)}`,
      };
    }

    default:
      // Everything else — add_item, resolve_thread, review_*, canvas_converted,
      // share_to_room — stays in the page's own feed. See the header.
      return null;
  }
}

/**
 * Collapse notices that describe ONE act.
 *
 * `handleAddComment` publishes `doc.comment` and then, synchronously in the
 * same callback, `doc.mention` when the text named somebody real. Both are
 * true and both are relay-worthy on their own — but they are one person
 * writing one sentence, and posting both puts that sentence in the room twice,
 * back to back, differing only in whether it leads with "@" or "💬".
 *
 * The mention wins because it is strictly the more informative of the two: it
 * carries the same excerpt AND says who was named.
 *
 * Batching is what makes this possible: the two publishes land in the same
 * tick, so a queue flushed a microtask later sees both and can choose.
 */
export function collapseNotices(batch: readonly RoomNotice[]): RoomNotice[] {
  const mentionedSections = new Set(
    batch.filter((n) => n.eventType === 'doc.mention').map((n) => n.sectionId ?? ''),
  );
  if (mentionedSections.size === 0) return [...batch];
  return batch.filter(
    (n) => !(n.eventType === 'doc.comment' && mentionedSections.has(n.sectionId ?? '')),
  );
}
