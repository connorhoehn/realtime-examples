// frontend/src/types/document.ts
//
// TypeScript types for the structured collaborative document.

export interface DocumentMeta {
  id: string;
  title: string;
  sourceType: 'transcript' | 'meeting' | 'notes' | 'custom';
  sourceId: string;
  createdBy: string;
  createdByName?: string;   // human-readable name of document creator
  createdAt: string;
  aiModel: string;
  status: 'draft' | 'review' | 'final';
  documentType?: string;   // template type identifier (e.g. 'meeting', 'retro', 'sprint')
  updatedAt?: string;      // ISO timestamp of last modification
  activeCallSessionId?: string;  // video session ID when a video call is active
  /**
   * The lobby whose conversation this page belongs to, e.g. `room:design`.
   *
   * A document used to have no persisted room at all — `sourceId` is written
   * as `''` at every creation site — so the only room signal was whichever
   * call session happened to be active while you were looking. That made the
   * in-page chat panel and the header's "Share to #room" appear and disappear
   * for reasons the reader could not see: open the same document from the
   * list rather than from a room and its conversation was simply gone.
   *
   * It is learned rather than declared, because none of the creation sites
   * know the room: the first time a document IS opened in a room, the page
   * records it here, and from then on the association survives the session.
   * A document that has never been opened in a room has no conversation, and
   * says so.
   */
  roomLobby?: string;
  /**
   * Which canvas surface this document is, when it is not an ordinary page.
   *
   * Written once by the seeder at creation. Read rather than inferred from the
   * body, because the body arrives over CRDT sync: "is it exactly one diagram
   * macro" is UNKNOWN for the first frames, and treating unknown as "no" flashes
   * a normal page and thrashes the sidebar on every open.
   */
  docShape?: 'diagram';
}

export interface TaskItem {
  id: string;
  text: string;
  status: 'pending' | 'acked' | 'done' | 'rejected';
  /** HUMAN LABEL — "Alice Chen". What the assignee badge renders. */
  assignee: string;
  /**
   * IDENTITY — the auth subject (`dev-alice`). What `GET /api/items/mine` is
   * keyed on, and the only reason an assigned item is findable from another
   * document. Optional because rows written before the label/identity split
   * do not carry one; such a row renders its badge and is simply absent from
   * the cross-document query.
   */
  assigneeId?: string;
  ackedBy: string;
  ackedAt: string;
  priority: 'low' | 'medium' | 'high';
  notes: string;
  dueDate?: string;    // ISO date string
  category?: string;   // categorization (e.g. 'start' | 'stop' | 'continue' in retros)
}

/** Specialized section renderer type — extends beyond the base `type` for richer UIs. */
export type SectionType =
  | 'tasks'
  | 'rich-text'
  | 'decisions'
  | 'timeline'
  | 'checklist'
  | 'rating'
  | 'voting';

export interface Section {
  id: string;
  type: 'summary' | 'tasks' | 'decisions' | 'notes' | 'custom';
  title: string;
  collapsed: boolean;
  items: TaskItem[];
  // Rich-text content is stored as Y.XmlFragment, not serialized here
  sectionType?: string;                       // renderer hint — built-in SectionType or user-defined field type ID
  metadata?: Record<string, unknown>;         // section-level metadata (dates, severity, etc.)
  placeholder?: string;                       // guidance text shown when section is empty
}

export interface DocumentData {
  meta: DocumentMeta;
  sections: Section[];
}

/**
 * A remote user's exact caret, as published by the section editor they are
 * focused in.
 *
 * `anchor` / `head` are Y.js *relative* positions in their serialized JSON
 * form (what `Y.createRelativePositionFromJSON` consumes). They are opaque
 * here on purpose: a relative position only becomes a document offset once
 * it is resolved against a specific Y.XmlFragment + ProseMirror binding, and
 * that resolution belongs to whoever owns an editor view. Consumers that
 * just want "which section is this person in" can read `sectionId` alone and
 * never touch the positions.
 */
export interface RemoteCaret {
  anchor: unknown;
  head: unknown;
  /** Section whose editor published this caret. */
  sectionId: string | null;
}

/**
 * Correlates a document-editor presence entry with a live call participant,
 * so a consumer holding a `Participant` can find that same human in the
 * call session (and vice versa) without guessing by display name.
 */
export interface CallIdentity {
  /** Server-assigned per-tab id from the video session join response. */
  participantId: string | null;
  /** The video session this participant id belongs to. */
  sessionId: string | null;
}

export interface Participant {
  clientId: string;
  userId: string;
  displayName: string;
  color: string;
  mode: 'editor' | 'reviewer' | 'reader';
  currentSectionId: string | null;
  lastSeen?: number; // Unix ms timestamp of last activity
  idle?: boolean;    // true when user has been inactive for 2+ minutes
  /**
   * Exact caret of this remote user, or null when they have no focused
   * editor. Published by the focused section editor only — see
   * `useSectionCursorGate`.
   */
  cursor?: RemoteCaret | null;
  /** Live-call identity for this presence entry, or null when not in a call. */
  call?: CallIdentity | null;
}

export type ViewMode = 'editor' | 'ack' | 'reader';

/**
 * WHERE a comment points, on a canvas page.
 *
 * A Y.js relative position, encoded — see `anchors.ts` in realtime-modules,
 * which creates and resolves these. The whole reason it is not a character
 * offset: a relative position names the character it sits beside by identity,
 * so it rebases automatically when a collaborator types above the comment. An
 * offset would keep pointing at the same NUMBER, which after an edit is a
 * different sentence — and it would do that silently.
 *
 * Structurally identical to realtime-modules' `CanvasAnchor` and to
 * platform-api's `DocumentCommentAnchor`. Declared rather than imported so the
 * app's type surface does not depend on a browser/CRDT library to describe a
 * row it fetched over HTTP; `isCanvasAnchor` is the runtime check when one is
 * about to be used.
 */
export interface CommentAnchor {
  /** Encoding version (`CANVAS_ANCHOR_VERSION`). */
  v: number;
  /** The Y.js root the position is relative to — `'body'` for a canvas page. */
  key: string;
  /** base64 of the encoded relative position for the start of the range. */
  start: string;
  /** base64 of the encoded relative position for the end of the range. */
  end: string;
  /** The text the range covered when the comment was written. */
  quote: string;
}

/** A flat comment as stored in Y.js. */
export interface CommentData {
  id: string;
  text: string;
  userId: string;
  displayName: string;
  color: string;
  timestamp: string;
  parentCommentId: string | null;
  /**
   * The span of prose this comment is about, when there is one.
   *
   * OPTIONAL, permanently. Every comment written before anchors existed has
   * none, and so does every reply (a reply is positioned by the thread it
   * belongs to). Those threads render as unanchored — in the gutter, without a
   * highlight — which is the truth about them. A migration that invented
   * anchors for them would be fabricating a claim about which sentence someone
   * meant.
   */
  anchor?: CommentAnchor;
  resolved?: boolean;
  resolvedBy?: string;
  resolvedAt?: string;
  /**
   * WS-J lane B: the agent run a ROOT comment was handed to. `suggested` means
   * the run's change is on the page as a suggestion under `suggestionKey`;
   * Accept / Reject of that suggestion settles it server-side
   * (useCommentSuggestionVerdicts → POST …/runs/:runId/review).
   */
  agentRequest?: CommentAgentRequest;
}

export interface CommentAgentRequest {
  runId: string;
  pipelineId: string;
  state: 'pending' | 'suggested' | 'accepted' | 'declined' | 'addressed' | 'refused' | 'failed';
  resolveOnApply: boolean;
  suggestionKey?: string;
  reviewedBy?: string;
}

/** A comment with nested replies, assembled client-side. */
export interface CommentThread extends CommentData {
  replies: CommentThread[];
}

/** Per-section review status (DocuSign-style acknowledgement). */
export interface SectionReview {
  userId: string;
  displayName: string;
  status: 'reviewed' | 'approved' | 'changes_requested';
  timestamp: string;
  comment?: string;
}
