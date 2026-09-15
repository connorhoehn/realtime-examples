// frontend/src/components/doc-editor/DocumentHeader.tsx
//
// Header bar with title, status, mode selector, participants, and export menu.

import { useState } from 'react';
import { Banner, Button, Chip, ConfirmDialog, IconButton, StatusPill } from '@connorhoehn/ui-components';
import { DocumentOwnership, type DocumentPerson } from '@connorhoehn/ui-components/doc-editor';
import type { ViewMode, DocumentMeta, Participant } from '../../types/document';
import type {
  DocumentLifecycleStatus,
  LegacyFinalClaim,
  LifecycleAction,
  LifecycleFailureKind,
} from '../../hooks/useDocumentLifecycle';
import ParticipantAvatars from './ParticipantAvatars';
import type { DocumentExportFormat } from './useDocumentActions';

/** The subset of the hook's failure the header needs to render. */
export interface LifecycleErrorView {
  kind: LifecycleFailureKind;
  message: string;
}

interface DocumentHeaderProps {
  /**
   * Extra rows for the ⋯ menu — actions that are real but not frequent enough
   * to earn a permanent button. The alternative is a toolbar that grows one
   * control per feature until none of them are findable.
   */
  extraMenuItems?: ReadonlyArray<{ id: string; label: string; onSelect: () => void }>;
  meta: DocumentMeta;
  mode: ViewMode;
  onModeChange: (mode: ViewMode) => void;
  /**
   * Suggestion mode is on: edits are proposals. Given together with
   * `onSuggestingChange`, the mode row shows Editing / Suggesting / Review /
   * Read — one row for one choice. The toolbar used to carry its own
   * Editing / Suggesting / Viewing pill beside this row's Editor / Review /
   * Read, two controls over the same two axes a reader could not tell apart.
   */
  suggesting?: boolean;
  onSuggestingChange?: (on: boolean) => void;
  participants: Participant[];
  onUpdateMeta: (patch: Partial<DocumentMeta>) => void;
  onExport: (format: DocumentExportFormat) => void;
  onToggleHistory: () => void;
  onToggleVideoCall?: () => void;
  onToggleVideoHistory?: () => void;
  isCallActive?: boolean;
  /**
   * Four-state call control. The boolean above can only say on/off, but the
   * page has to distinguish "no call", "a room call you could join", "on a
   * call", and "docked here" — see deriveCallAffordance. Absent props keep
   * the old boolean behaviour exactly.
   *
   * NOTE: the library's DocumentHeader gained the same props; this is the
   * app's fork of that component and the two have to be kept in step until
   * the fork is retired.
   */
  callVariant?: 'idle' | 'available' | 'active';
  callLabel?: string;
  onClearDocument: () => void;
  onJumpToUser?: (participant: Participant) => void;
  sections?: { id: string; title: string }[];
  onToggleMyItems?: () => void;
  /**
   * Opens the panel showing the conversation this page belongs to.
   *
   * Absent hides the button entirely, for the same reason "Share to #room" is
   * absent rather than disabled off a document that belongs to no room: a
   * greyed control is a promise the page cannot keep, and the reader is left
   * guessing whether it is broken, loading, or gated on a permission.
   */
  onToggleChat?: () => void;
  /** Names the destination in the label, so the button says where it goes. */
  chatRoomName?: string | null;
  /** Unread messages in that conversation; omitted or 0 shows no badge. */
  chatUnreadCount?: number;
  /**
   * Host element for document-format actions that belong in the toolbar rather
   * than above the content — currently just "Convert to page", which the canvas
   * pane portals in. A ref rather than a node because the pane that owns the
   * button is mounted elsewhere in the tree.
   */
  formatActionsRef?: (el: HTMLDivElement | null) => void;
  myItemCount?: number;
  commentCount?: number;
  onBack?: () => void;
  onFollowUser?: (participant: Participant) => void;
  followingUserId?: string | null;
  /**
   * @deprecated Accepted and IGNORED. Nothing renders these.
   *
   * The CRDT Finalize/Unlock controls are deleted, not hidden — there is no
   * element in this component wired to either handler, so passing one has no
   * effect of any kind. They survive as props for exactly one reason:
   * DocumentEditorPage still passes them, that file is owned by another change
   * in flight, and removing the props would break its build rather than fix
   * anything. Delete both the moment the page stops passing them; see the
   * handover note in that file's section of the report.
   */
  onFinalize?: () => void;
  /** @deprecated Accepted and IGNORED. See `onFinalize`. */
  onUnlock?: () => void;
  pastCallsCount?: number;

  // ---- Server-enforced review lifecycle ------------------------------------
  //
  // These come straight off useDocumentLifecycle. The header renders what the
  // SERVER says the caller may do and nothing else — there is deliberately no
  // client-side copy of the transition table or the role model here, because a
  // second copy of the rules is exactly what made the CRDT "Finalize" a lie.
  //
  // THE CRDT Finalize/Unlock PAIR THAT USED TO SIT HERE IS GONE, and the note
  // explaining why the two control sets coexisted went with it. The reason it
  // could not be removed before was that Finalize had no server transition to
  // map onto — the server offered no route from draft to a locked document, so
  // wiring the button to `submit_for_review` or `approve` would have
  // misdescribed it. `finalize` now exists as a real, owner-only, terminal
  // transition, so there is one vocabulary again and the duplicate set is not
  // hidden, it has nothing left to represent.
  //
  // Note that Unlock did NOT survive either, and that is the substantive half
  // of the change rather than a tidy-up: `finalized` is terminal, so there is
  // no unlock for it, and `approved` is reopened through the server's `reopen`
  // action, which arrives in `lifecycleActions` like every other action.
  /** Server's current status. The only status this header renders. */
  lifecycleStatus?: DocumentLifecycleStatus;
  /**
   * Who the document belongs to. Rendered beside the status, because "whose is
   * this" is the first question anyone opening someone else's page asks and
   * the status pill cannot answer it.
   */
  owner?: DocumentPerson | null;
  /** Everyone else with access, owner excluded. */
  collaborators?: readonly DocumentPerson[];
  /** Opens the share surface. Omit and no Share control is offered. */
  onShare?: () => void;
  /** True when nothing leaves the current state, for anyone. Says so in words. */
  lifecycleTerminal?: boolean;
  /**
   * Set only for a document the pre-lifecycle CRDT Finalize marked 'final'
   * that has never had a server transition. Rendered as an unresolved claim,
   * never as a status — see LegacyFinalClaim in useDocumentLifecycle.
   */
  lifecycleLegacyClaim?: LegacyFinalClaim | null;
  /** Actions the server offered THIS caller. One button each; nothing else. */
  lifecycleActions?: LifecycleAction[];
  /** True during the first load / a refresh — the toolbar says so rather than showing nothing. */
  lifecycleLoading?: boolean;
  /** True while a transition is in flight; blocks a second click. */
  lifecycleBusy?: boolean;
  /** Last refusal. Rendered per-kind — see lifecycleRefusalLead. */
  lifecycleError?: LifecycleErrorView | null;
  onDismissLifecycleError?: () => void;
  /** Runs a transition. Absent = the page is not wired to the lifecycle at all. */
  onLifecycleAction?: (action: LifecycleAction, reason?: string) => void;
  /**
   * Deliberate "Take ownership" action for a document nobody owns yet.
   *
   * WHY THIS IS A PROP AND NEVER AN AUTOMATIC RETRY: the server answers 403
   * `owner_not_established` when a document has no owner on record, and there
   * is a claim endpoint that would clear it. Calling that endpoint in response
   * to the 403 would rebuild the trust-on-first-use hole the lifecycle exists
   * to close — the first person to merely OPEN a document would silently
   * become its owner, just over two requests instead of one. So the claim is
   * only ever reachable through a button the user presses, behind a dialog
   * that says what they are taking on. Absent handler = no button.
   */
  onClaimOwnership?: () => void;
  /**
   * Share-this-page-into-the-room action. The page passes `onShareToRoom`
   * ONLY when there is a room to share into (`useShareToRoom().canShare`), and
   * its absence is what hides the control — see the render site for why an
   * absent action beats a disabled one here.
   *
   * NOTE: like `callVariant` above, these live on the app's FORK of the
   * library's DocumentHeader; the two components have to be kept in step until
   * the fork is retired.
   */
  onShareToRoom?: () => void;
  /** Names the destination in the label ("Share to #design"). */
  shareRoomName?: string | null;
  /** True from click until the room acknowledges — keeps the click from repeating. */
  sharingToRoom?: boolean;
  /** Outcome of the last share, success or failure. Never silence. */
  shareStatus?: { tone: 'success' | 'error'; text: string } | null;
  onDismissShareStatus?: () => void;
}

// ---------------------------------------------------------------------------
// Class recipes
//
// These were inline style objects until they were de-inlined. Everything here
// is a ui-components token utility, so the header follows the theme in light,
// dark and the default "system" setting; each background carries its paired
// ink. The offset is `app-sticky-below-subnav` from the app's own stylesheet,
// not a Tailwind arbitrary value: this app has no Tailwind build, so the
// previous `top-[53px] z-[34]` emitted no rule at all and this header was
// `position: sticky` with `top: auto` — it never stuck. It also belongs below
// BOTH rows of chrome, not just the first: the section band is itself sticky
// at the header's height, so a document header pinned to 53px slid underneath
// it on scroll.
// ---------------------------------------------------------------------------

const HEADER_CLASS =
  'sticky app-sticky-below-subnav flex shrink-0 flex-col gap-1.5 border-b border-border ' +
  'bg-surface px-4 py-2 text-text-primary';

// `flex-1`, not just a min-width: an <input> has a fixed intrinsic width of
// about 20 characters and does not grow to its content, so "Q2 Sprint Planning
// - Meeting Notes" rendered as "Q2 Sprint Planning - Mee" — clipped mid-word,
// with no ellipsis to admit it. The min-width stays as the floor for when the
// row is crowded.
const TITLE_INPUT_CLASS =
  'flex-1 min-w-[180px] rounded-[4px] border border-transparent bg-transparent px-2 py-1 ' +
  'font-[inherit] text-[16px] font-semibold text-text-primary outline-none ' +
  'focus:border-primary';

/** Muted one-liners sitting beside the title (auto-save note, last-edited). */
const HEADER_NOTE_CLASS = 'text-[11px] text-text-tertiary';

// `overflow-hidden` here used to be a silent amputation. The extras group is
// one item per conversation you belong to, so on an account with a dozen rooms
// the menu measured 989px inside a 932px viewport -- and everything below the
// fold (Print, all three Exports, Clear Document) was unreachable, with no
// scrollbar to hint that it existed. The menu is now bounded by the viewport
// and scrolls; the extras group additionally gets its own scroll region below,
// so the fixed actions stay pinned rather than scrolling away behind a long
// room list.
const DROPDOWN_CLASS =
  'absolute right-0 top-full z-50 mt-1 min-w-[160px] uic-menu-scroll rounded-[6px] ' +
  'border border-border bg-surface text-text-primary shadow-[0_4px_12px_rgba(0,0,0,0.1)]';

// Past this many extras the group scrolls in place (`uic-menu-group-scroll`).
// Six is what fits without pushing the export rows off a 900px-tall window.
const EXTRAS_SCROLL_THRESHOLD = 6;

const DROPDOWN_ITEM_CLASS =
  'block w-full cursor-pointer border-none bg-transparent px-3.5 py-2 text-left ' +
  'font-[inherit] text-[13px] text-text-primary hover:bg-surface-hover';

/** Clear Document. Red is reserved for "content is about to be gone". */
const DROPDOWN_DANGER_ITEM_CLASS =
  'block w-full cursor-pointer border-none bg-transparent px-3.5 py-2 text-left ' +
  'font-[inherit] text-[13px] text-danger-fg hover:bg-danger-bg';

const DROPDOWN_SEPARATOR_CLASS = 'my-1 border-t border-border-subtle';

// `statusBadge` used to live here, mapping the Y.Doc's draft/review/final onto
// pill colours. It is gone with the CRDT status itself: the header renders the
// server's status through ui-components' StatusPill, and there is no second
// status left to paint.

/** One row, one choice: which surface, and — on the editor — whether edits are proposals. */
type ModeChoice = { id: string; mode: ViewMode; suggesting: boolean; label: string };
const modeChoices = (withSuggesting: boolean): ModeChoice[] => [
  { id: 'editor', mode: 'editor', suggesting: false, label: withSuggesting ? 'Editing' : 'Editor' },
  ...(withSuggesting ? [{ id: 'suggesting', mode: 'editor' as ViewMode, suggesting: true, label: 'Suggesting' }] : []),
  { id: 'ack', mode: 'ack', suggesting: false, label: 'Review' },
  { id: 'reader', mode: 'reader', suggesting: false, label: 'Read' },
];

/**
 * Tone classes for the call control.
 *
 * `active` and `available` are the two states the old boolean could not tell
 * apart. Each is a bg/ink/border triple from one token family, so neither
 * inverts in dark mode.
 */
const CALL_VARIANT_CLASS: Record<'idle' | 'available' | 'active', string> = {
  active: 'bg-success-bg text-success-fg border-success-border',
  // Offered, not running — reads as available rather than dead.
  available: 'bg-info-bg text-info-fg border-info-border',
  idle: '',
};

// ---------------------------------------------------------------------------
// Lifecycle presentation
//
// Labels and dialog copy only. There is no `from`/`to`/allowed-roles data here
// on purpose: what a caller may do arrives from the server in
// `lifecycleActions`, and anything this file "knew" about the rules would be a
// second transition table waiting to drift out of step with the first.
// ---------------------------------------------------------------------------

const lifecycleActionLabels: Record<LifecycleAction, string> = {
  submit_for_review: 'Submit for review',
  withdraw: 'Withdraw from review',
  approve: 'Approve',
  request_changes: 'Request changes',
  revise: 'Back to draft',
  reopen: 'Reopen',
  finalize: 'Finalize',
};

const lifecycleActionBlurb: Record<LifecycleAction, string> = {
  submit_for_review: 'The document goes to its designated reviewers, who are then expected to respond.',
  withdraw: 'The document goes back to draft and the reviewers stop being asked for a verdict.',
  approve: 'The document is signed off and becomes read-only until its owner reopens it.',
  request_changes: 'The document goes back to its owner with your objection attached.',
  revise: 'The document returns to draft so the requested changes can be made.',
  reopen: 'An approved document becomes editable again, and its sign-off no longer stands.',
  // Every other blurb describes a move; this one has to describe a door
  // closing. It says "no one" rather than "you cannot" on purpose: the
  // previous Finalize was reversible by anyone with the page open, so a reader
  // who knows the old button will assume Unlock is still somewhere.
  finalize:
    'The document is closed permanently. It becomes read-only for everyone, ' +
    'and there is no unlock: no owner, reviewer or administrator can reopen ' +
    'it afterwards, and no further reviews can be requested on it. This is ' +
    'the only action in the document that cannot be undone.',
};

/** The word the finalize dialog asks the user to type. */
const FINALIZE_CONFIRMATION_WORD = 'FINALIZE';

/**
 * Actions whose confirmation needs more than a click.
 *
 * `finalize` is the only irreversible transition, so it is the only one that
 * asks the user to type a word. That is not ceremony for its own sake: every
 * other dialog in this header guards something a second action can put back,
 * and a confirm button in the same place with the same shape trains the reflex
 * that the dialog is a formality. Typing breaks the reflex exactly once, on
 * the one action where being wrong is permanent.
 */
const lifecycleTypedConfirmation: readonly LifecycleAction[] = ['finalize'];

/**
 * Actions that hand the document BACK to someone. The person on the other end
 * gets a decision they did not ask for, so "why" is not optional — the confirm
 * button stays disabled until there is one.
 */
const lifecycleReasonRequired: readonly LifecycleAction[] = ['request_changes'];

/**
 * How each server status paints.
 *
 * `finalized` is `neutral` rather than `success` deliberately — green reads as
 * "this went well", and the useful thing to convey about a terminal state is
 * that it is closed, not that it is good news.
 */
const lifecycleStatusTone: Record<
  DocumentLifecycleStatus,
  'success' | 'error' | 'warning' | 'info' | 'neutral' | 'pending'
> = {
  draft: 'neutral',
  in_review: 'pending',
  changes_requested: 'warning',
  approved: 'success',
  finalized: 'neutral',
};

function lifecycleStatusLabel(status: DocumentLifecycleStatus): string {
  return status.replace(/_/g, ' ');
}

/**
 * One lead sentence per refusal kind.
 *
 * These MUST stay distinct. "Something went wrong" is the same message for a
 * permission you do not have, a document that moved under you, and a dropped
 * connection — three situations with three different next steps (ask someone,
 * look at what changed, try again). The hook already separates them; this is
 * where that work becomes visible.
 */
const lifecycleRefusalLead: Record<LifecycleFailureKind, string> = {
  forbidden: 'You are not allowed to make this change.',
  conflict: 'Someone else changed this document — the latest status has been reloaded.',
  network: 'The server could not be reached, so nothing was changed.',
  invalid: 'That change is not possible from the document’s current status.',
  busy: 'A status change is already in progress.',
  unknown: 'The server refused the change.',
};

/**
 * The 403 that means "this document has no owner on record". The hook surfaces
 * the server's prose rather than its `code`, so match the prose — the point is
 * only to EXPLAIN the refusal, never to act on it.
 */
function isOwnerlessRefusal(error: LifecycleErrorView | null | undefined): boolean {
  return !!error && error.kind === 'forbidden' && /no established owner/i.test(error.message);
}

export default function DocumentHeader({
  meta,
  mode,
  onModeChange,
  suggesting = false,
  onSuggestingChange,
  participants,
  onUpdateMeta,
  onExport,
  extraMenuItems,
  onToggleHistory,
  onToggleVideoCall,
  onToggleVideoHistory,
  callVariant,
  callLabel,
  onClearDocument,
  onJumpToUser,
  sections,
  onToggleMyItems,
  onToggleChat,
  chatRoomName,
  chatUnreadCount,
  formatActionsRef,
  myItemCount,
  commentCount,
  onBack,
  onFollowUser,
  followingUserId,
  pastCallsCount,
  onShareToRoom,
  shareRoomName,
  sharingToRoom,
  shareStatus,
  onDismissShareStatus,
  lifecycleStatus,
  owner,
  collaborators,
  onShare,
  lifecycleTerminal,
  lifecycleLegacyClaim,
  lifecycleActions,
  lifecycleLoading,
  lifecycleBusy,
  lifecycleError,
  onDismissLifecycleError,
  onLifecycleAction,
  onClaimOwnership,
}: DocumentHeaderProps) {
  const [showMore, setShowMore] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);

  // The action awaiting confirmation, and the reason typed into that dialog.
  const [pendingAction, setPendingAction] = useState<LifecycleAction | null>(null);
  const [reason, setReason] = useState('');
  const [typedConfirmation, setTypedConfirmation] = useState('');
  const [confirmClaim, setConfirmClaim] = useState(false);

  const offeredActions = lifecycleActions ?? [];
  const reasonRequired = pendingAction != null && lifecycleReasonRequired.includes(pendingAction);
  const typedRequired =
    pendingAction != null && lifecycleTypedConfirmation.includes(pendingAction);
  // Trimmed and case-insensitive: the point is to interrupt a reflex, not to
  // fail someone whose shift key was late.
  const typedSatisfied =
    !typedRequired ||
    typedConfirmation.trim().toUpperCase() === FINALIZE_CONFIRMATION_WORD;
  const ownerless = isOwnerlessRefusal(lifecycleError);

  const closeLifecycleDialog = () => {
    setPendingAction(null);
    setReason('');
    setTypedConfirmation('');
  };

  // A destructive prompt that says "this document" tells the user nothing they
  // could act on — with several tabs open it is not even clear WHICH document
  // is about to be emptied. Name it, and fall back to the same placeholder the
  // title input shows so the dialog and the header agree.
  const docLabel = meta.title.trim() || 'Untitled document';

  return (
    // testid: e2e/app-chrome-contrast.spec.ts uses this to prove the editor
    // really rendered before it makes any claim about the editor's theming.
    <header data-testid="document-header" className={HEADER_CLASS}>
      {/* Row 1: breadcrumb + title + status + participants */}
      <div className="flex items-center justify-between gap-2">
        {/* `min-w-0` lets this group actually shrink; without it a long title
            pushes the participants off the right edge instead of yielding. */}
        <div className="flex flex-1 min-w-0 items-center gap-[10px]">
          {onBack && (
            <Button
              variant="ghost"
              size="sm"
              onClick={onBack}
              className="border-none px-0 py-0.5 text-[13px] font-normal text-primary"
            >
              &larr; Documents
            </Button>
          )}
          {/* The focus ring is `focus:border-primary` rather than the pair of
              onFocus/onBlur handlers that used to poke `style.borderColor`
              directly — a hardcoded #3b82f6 that could not follow the theme. */}
          <input
            className={TITLE_INPUT_CLASS}
            value={meta.title}
            placeholder="Untitled document"
            onChange={(e) => onUpdateMeta({ title: e.target.value })}
          />
          {/* ONE status, and it is the server's.

              The CRDT badge that used to sit here rendered `meta.status`, a
              Y.Doc field any connected client could set. It was shown beside
              the server's status rather than merged with it, because merging
              two values that can disagree hides which one is authoritative.
              There is now nothing to merge: the Y.Doc status is neither read
              here nor written anywhere, and this pill is the document's
              status. The disagreement it was guarding against cannot arise
              because the second value is gone, not because it is hidden. */}
          {lifecycleStatus && (
            <StatusPill
              data-testid="lifecycle-status"
              state={lifecycleStatusTone[lifecycleStatus]}
              label={lifecycleStatusLabel(lifecycleStatus)}
            />
          )}
          {/* Beside the status, not behind a menu: the state of a document and
              whose it is are read together. */}
          <DocumentOwnership
            owner={owner ?? null}
            collaborators={collaborators ?? []}
            {...(onShare ? { onShare } : {})}
          />
          {/* Terminality is stated, not left to be inferred from an empty
              toolbar. Without this the reader sees a status they do not
              recognise and no buttons, which looks exactly like "still
              loading" or "you lack a permission". */}
          {lifecycleTerminal && (
            <span
              data-testid="lifecycle-terminal-note"
              className="text-[11px] italic text-[var(--color-text-tertiary)]"
            >
              Closed permanently — no further changes, for anyone
            </span>
          )}
          {mode === 'editor' && (
            <span className={`${HEADER_NOTE_CLASS} italic`}>
              Auto-saved
            </span>
          )}
          {meta.updatedAt && (
            <span className={HEADER_NOTE_CLASS}>
              Last edited {(() => {
                const diff = Date.now() - new Date(meta.updatedAt).getTime();
                const mins = Math.floor(diff / 60000);
                if (mins < 1) return 'just now';
                if (mins < 60) return `${mins}m ago`;
                const hrs = Math.floor(mins / 60);
                if (hrs < 24) return `${hrs}h ago`;
                return `${Math.floor(hrs / 24)}d ago`;
              })()}
            </span>
          )}
          {commentCount != null && commentCount > 0 && (
            <Chip
              tone="neutral"
              size="sm"
              className="rounded-full px-2.5"
              icon={
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                </svg>
              }
            >
              {commentCount}
            </Chip>
          )}
        </div>
        {participants.length > 0 && (
          <ParticipantAvatars participants={participants} sections={sections} onJumpToUser={onJumpToUser} onFollowUser={onFollowUser} followingUserId={followingUserId} />
        )}
      </div>

      {/* Row 2: mode selector + actions */}
      <div className="flex flex-wrap items-center justify-between gap-1">
        <div className="flex gap-1" role="group" aria-label="Document mode">
          {modeChoices(Boolean(onSuggestingChange)).map((c) => {
            const active = mode === c.mode && (c.mode !== 'editor' || suggesting === c.suggesting);
            return (
              <Button
                key={c.id}
                size="sm"
                variant={active ? 'primary' : 'secondary'}
                aria-pressed={active}
                data-testid={`mode-btn-${c.id}`}
                onClick={() => {
                  // Surface first, then tracking: the other order flips
                  // suggestion mode on editors about to unmount, and the ones
                  // that mount in their place read it at registration.
                  if (mode !== c.mode) onModeChange(c.mode);
                  if (onSuggestingChange && suggesting !== c.suggesting) onSuggestingChange(c.suggesting);
                }}
              >
                {c.label}
              </Button>
            );
          })}
        </div>
        <div className="flex items-center gap-2">

          {/* Format actions, portaled in by whoever owns them. Rendered only
              when a host actually wants the slot — an always-present empty div
              still costs a gap in this flex row. */}
          {formatActionsRef && (
            <div ref={formatActionsRef} className="flex items-center gap-2" />
          )}

          {/* My Items — always visible */}
          <Button variant="secondary" size="sm" onClick={onToggleMyItems}>
            My Items{myItemCount ? ` (${myItemCount})` : ''}
          </Button>

          {/* The room this page lives in — ONE control, not three.

              This row used to carry "Chat · #room", "Share to #room" and a
              "Call" button side by side, and read as three unrelated actions
              that happened to name the same place. They are one thing: the
              conversation this document belongs to. So it is drawn once, as
              a pill named after the room, and the things you do with that
              room hang off it — read it (the name itself, with what is
              unread), post this page into it (the share glyph), and, when the
              room has a call going that you are not on, join it. There is no
              "start a call" here any more: starting calls is the app header's
              job, and a call that already exists reaches this page by being
              dragged onto it. */}
          {(onToggleChat || onShareToRoom || (onToggleVideoCall && (callVariant === 'available' || callVariant === 'active'))) && (
            <div
              className="flex h-8 items-center gap-0.5 rounded-md border border-border bg-surface pl-0.5 pr-0.5"
              data-testid="document-room-pill"
              data-room={chatRoomName ?? shareRoomName ?? ''}
            >
              {onToggleChat ? (
                <Button
                  variant="ghost"
                  size="sm"
                  // Borderless inside the pill: the pill is the border. A
                  // ghost button brings its own and the two read as a double.
                  className="inline-flex items-center gap-1.5 whitespace-nowrap border-0"
                  data-testid="document-chat-toggle"
                  onClick={onToggleChat}
                  title={chatRoomName ? `Open the conversation in ${chatRoomName}` : 'Open this page\u2019s conversation'}
                >
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                  </svg>
                  <span>{chatRoomName ? `#${chatRoomName}` : 'Conversation'}</span>
                  {chatUnreadCount ? (
                    <Chip tone="accent" size="xs" mono data-testid="document-chat-unread">{chatUnreadCount}</Chip>
                  ) : null}
                </Button>
              ) : (chatRoomName ?? shareRoomName) ? (
                <span className="px-1.5 text-xs font-medium text-text-primary">#{chatRoomName ?? shareRoomName}</span>
              ) : null}
              {onShareToRoom && (
                <IconButton
                  aria-label={sharingToRoom ? 'Sharing…' : `Share to #${shareRoomName ?? 'room'}`}
                  title={shareRoomName ? `Post a link to this page in #${shareRoomName}` : 'Post a link to this page in the room'}
                  variant="ghost"
                  size="sm"
                  className="border-0"
                  data-testid="share-to-room-btn"
                  data-sharing={sharingToRoom ? 'true' : 'false'}
                  disabled={sharingToRoom}
                  onClick={onShareToRoom}
                  icon={
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M4 12v7a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-7" />
                      <path d="M16 6l-4-4-4 4M12 2v13" />
                    </svg>
                  }
                />
              )}
              {onToggleVideoCall && callVariant === 'available' && (
                <Button
                  variant="primary"
                  size="sm"
                  onClick={onToggleVideoCall}
                  data-call-variant="available"
                  data-testid="doc-call-button"
                  title="This room has a call going — join it"
                >
                  {callLabel ?? 'Join call'}
                </Button>
              )}
              {onToggleVideoCall && callVariant === 'active' && (
                <Button
                  variant="secondary"
                  size="sm"
                  className={CALL_VARIANT_CLASS.active}
                  onClick={onToggleVideoCall}
                  aria-pressed
                  data-call-variant="active"
                  data-testid="doc-call-button"
                >
                  {callLabel ?? 'In call'}
                </Button>
              )}
            </div>
          )}
          {/* The receipt of a share — success or failure — beside the pill.
              Sharing puts something in a place you are not looking; saying
              nothing at all is the one unacceptable answer. */}
          {shareStatus && (
            <span
              role="status"
              data-testid="share-to-room-status"
              data-tone={shareStatus.tone}
              className={`inline-flex items-center gap-1 text-[12px] ${
                shareStatus.tone === 'error' ? 'text-danger-fg' : 'text-success-fg'
              }`}
            >
              {shareStatus.text}
              {shareStatus.tone === 'error' && onDismissShareStatus && (
                <IconButton
                  aria-label="Dismiss share error"
                  variant="ghost"
                  size="sm"
                  onClick={onDismissShareStatus}
                  className="border-none p-0 text-[12px] text-current"
                >
                  ✕
                </IconButton>
              )}
            </span>
          )}
          {/* Server-enforced lifecycle actions — the ONLY status controls.

              Every button here exists because the server named it in
              `availableActions` for THIS caller; an action it did not offer is
              not rendered, disabled, or hinted at. That is the entire reason
              for asking the server instead of guessing locally, and it is why
              hiding a button is never the mechanism: the server refuses the
              call too. A caller who reconstructs the POST by hand gets a 403
              or a 409, which is what makes the absence of a button honest
              rather than decorative.

              Finalize is in this list like everything else. It is not a
              special-cased button — the server offers `finalize` only to the
              owner of an `approved` document with no outstanding reviews, so
              the toolbar shows it exactly then and never has to know why. */}
          {onLifecycleAction && (
            <div data-testid="lifecycle-actions" className="flex items-center gap-1.5">
              {lifecycleLoading && offeredActions.length === 0 && (
                <span
                  data-testid="lifecycle-loading"
                  className="text-xs text-[var(--color-text-tertiary)]"
                >
                  Checking review status…
                </span>
              )}
              {offeredActions.map((action) => (
                <Button
                  key={action}
                  type="button"
                  size="sm"
                  // Finalize is the one irreversible action in the toolbar, so
                  // it is the one that does not look like its neighbours.
                  variant={action === 'finalize' ? 'danger' : 'secondary'}
                  data-testid={`lifecycle-action-${action}`}
                  disabled={lifecycleBusy}
                  onClick={() => {
                    setReason('');
                    setTypedConfirmation('');
                    setPendingAction(action);
                  }}
                >
                  {lifecycleActionLabels[action]}
                </Button>
              ))}
              {/* Ownership is claimed ONLY here, by hand. See onClaimOwnership. */}
              {onClaimOwnership && (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  data-testid="claim-ownership-btn"
                  onClick={() => setConfirmClaim(true)}
                >
                  Take ownership
                </Button>
              )}
            </div>
          )}

          {/* ⋯ More — secondary actions + export */}
          {/* Hand-rolled rather than ui-components' DropdownMenu: every item
              here is addressed by `data-testid` from a unit or e2e spec, and
              DropdownMenuItem carries only a label, so the library component
              cannot express these. De-inlined instead; the hover paint that
              used to be onMouseEnter/onMouseLeave writing a hardcoded #f3f4f6
              is now `hover:bg-surface-hover`, which follows the theme. */}
          <div className="relative">
            <Button
              variant="secondary"
              size="sm"
              className="tracking-wide"
              onClick={() => setShowMore((v) => !v)}
              title="More actions"
            >
              ⋯
            </Button>
            {showMore && (
              <div className={DROPDOWN_CLASS}>
                <button type="button" className={DROPDOWN_ITEM_CLASS} onClick={() => { onToggleHistory(); setShowMore(false); }}>
                  History
                </button>
                {onToggleVideoHistory && (pastCallsCount ?? 0) > 0 && (
                  <button type="button" className={DROPDOWN_ITEM_CLASS} onClick={() => { onToggleVideoHistory(); setShowMore(false); }}>
                    Past Calls ({pastCallsCount})
                  </button>
                )}
                {extraMenuItems && extraMenuItems.length > 0 && (
                  <div
                    data-testid="document-header-menu-extras"
                    className={
                      extraMenuItems.length > EXTRAS_SCROLL_THRESHOLD
                        ? 'uic-menu-group-scroll'
                        : undefined
                    }
                  >
                    {extraMenuItems.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        data-testid={`document-header-menu-${item.id}`}
                        className={DROPDOWN_ITEM_CLASS}
                        onClick={() => { item.onSelect(); setShowMore(false); }}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                )}
                <div className={DROPDOWN_SEPARATOR_CLASS} />
                {/* Print is not an export and does not sit in the export group.
                    It writes no file — it hands the page to the browser's own
                    print dialog, which is also where "Save as PDF" lives, so
                    this is the row that gets you a PDF of the REAL page
                    (tables, images, the sheet's margins) rather than the
                    flattened re-render "Export Pdf" produces from markdown.

                    ⌘P is shown because it works: the same sheet is mounted on
                    the browser's own `beforeprint`, so the shortcut and this
                    row cannot print different documents. */}
                <button
                  type="button"
                  data-testid="document-header-print"
                  className={`${DROPDOWN_ITEM_CLASS} flex items-center justify-between gap-4`}
                  onClick={() => { onExport('print'); setShowMore(false); }}
                >
                  <span>Print</span>
                  <span aria-hidden className="text-text-tertiary text-xs">⌘P</span>
                </button>
                <div className={DROPDOWN_SEPARATOR_CLASS} />
                {(['markdown', 'pdf', 'json'] as const).map((fmt) => (
                  <button
                    key={fmt}
                    type="button"
                    data-testid={`document-header-export-${fmt}`}
                    className={DROPDOWN_ITEM_CLASS}
                    onClick={() => { onExport(fmt); setShowMore(false); }}
                  >
                    Export {fmt.charAt(0).toUpperCase() + fmt.slice(1)}
                  </button>
                ))}
                <div className={DROPDOWN_SEPARATOR_CLASS} />
                <button type="button"
                  className={DROPDOWN_DANGER_ITEM_CLASS}
                  data-testid="clear-document-btn"
                  onClick={() => { setShowMore(false); setConfirmClear(true); }}
                >
                  Clear Document
                </button>
              </div>
            )}
          </div>

        </div>
      </div>

      {/* Row 3: the refusal, on its own line.

          A refusal can be a sentence of server prose, and squeezing that into
          the toolbar either truncates it or wrecks the button row. It also
          belongs where a screen reader will announce it, hence role="status".
          `data-kind` is the machine-readable half of "these are three
          different situations". */}
      {lifecycleError && (
        <Banner
          variant={lifecycleError.kind === 'conflict' ? 'warning' : 'error'}
          {...(onDismissLifecycleError ? { onDismiss: onDismissLifecycleError } : {})}
        >
          {/* The testid and `data-kind` sit together on this span rather than
              on the Banner: `data-kind` is the machine-readable half of "these
              are several different situations" and both the unit tests and the
              e2e specs read it off the same element they find by testid.
              Banner does not forward unknown props, so splitting them across
              two elements would silently drop the attribute.

              The lead sentence is rendered here too, rather than through
              Banner's `title`, so that the element found by testid still
              contains the whole message — a caller reading `.textContent` off
              it gets the lead and the detail, exactly as before. */}
          <span data-testid="lifecycle-error" data-kind={lifecycleError.kind}>
            <strong>{lifecycleRefusalLead[lifecycleError.kind]}</strong>{' '}
            <span data-testid="lifecycle-error-detail">{lifecycleError.message}</span>
            {ownerless && (
              <>
                {' '}
                <span data-testid="lifecycle-ownerless-note">
                  Nobody owns this document yet. Ownership is never taken on your behalf —
                  {onClaimOwnership
                    ? ' use “Take ownership” above if it should be yours.'
                    : ' its owner has to claim it deliberately.'}
                </span>
              </>
            )}
          </span>
        </Banner>
      )}

      {/* The pre-lifecycle "final" claim.

          This is what a document finalized by the OLD button looks like now.
          The Y.Doc says 'final'; the server has never recorded a transition on
          it, so the server says draft — and the server is the status. Rather
          than quietly unlocking a document its author believes is closed, or
          quietly honouring a value any client could have written, the header
          reports the disagreement and says which side won and what to do.

          There is no "restore it" button here on purpose. A one-click path
          from a CRDT string to a terminal server state would be the original
          bug with a nicer interface; the way to close this document is the
          ordinary route, which is exactly the point of having a state machine.
          See LegacyFinalClaim in useDocumentLifecycle for why no automatic
          migration is possible even in principle. */}
      {lifecycleLegacyClaim && (
        <Banner
          variant="warning"
          title="This document was marked final before the status moved to the server."
          data-testid="lifecycle-legacy-claim"
        >
          Nothing on the server records it being finalized, reviewed or approved, so it
          counts as{' '}
          <strong>{lifecycleStatusLabel(lifecycleLegacyClaim.serverStatus)}</strong> and is
          editable again. The old marker was a value any connected client could set, which
          is why it is not being taken as a status. To close it for good, take it through
          review and use Finalize — that route records who approved it and when.
        </Banner>
      )}

      {/* The ask in front of every lifecycle transition.

          The reason field lives in ConfirmDialog's children slot rather than a
          `window.prompt` for the same reasons the dialogs below exist, plus one
          this ask has on its own: prompt() cannot express "required", so a
          rejection with an empty reason would go through and the owner would be
          told to change something with no indication of what. Here the confirm
          button is simply disabled until there is a reason. */}
      <ConfirmDialog
        open={pendingAction != null}
        // `destructive` for finalize — the red this header otherwise reserves
        // for Clear Document. That reservation is deliberate elsewhere in this
        // file ("red should keep meaning content is about to be gone"), and
        // finalize earns it on the other axis: nothing is deleted, but nothing
        // can be undone either, which is the property red is actually warning
        // about.
        tone={typedRequired ? 'destructive' : reasonRequired ? 'caution' : 'info'}
        title={pendingAction ? `${lifecycleActionLabels[pendingAction]} — “${docLabel}”?` : ''}
        body={pendingAction ? lifecycleActionBlurb[pendingAction] : ''}
        confirmLabel={pendingAction ? lifecycleActionLabels[pendingAction] : 'Confirm'}
        cancelLabel={typedRequired ? 'Keep it open' : 'Cancel'}
        confirmDisabled={(reasonRequired && reason.trim().length === 0) || !typedSatisfied}
        onConfirm={() => {
          const action = pendingAction;
          const text = reason.trim();
          closeLifecycleDialog();
          if (action) onLifecycleAction?.(action, text || undefined);
        }}
        onCancel={closeLifecycleDialog}
      >
        {typedRequired && (
          <div className="mb-3">
            <label
              className="mb-1 block text-xs font-semibold text-[var(--color-text-primary)]"
              htmlFor="lifecycle-finalize-confirm"
            >
              Type {FINALIZE_CONFIRMATION_WORD} to confirm
            </label>
            <input
              id="lifecycle-finalize-confirm"
              data-testid="lifecycle-finalize-confirm-input"
              value={typedConfirmation}
              autoComplete="off"
              onChange={(e) => setTypedConfirmation(e.target.value)}
              placeholder={FINALIZE_CONFIRMATION_WORD}
              className="w-full rounded-md border border-[var(--color-border-field)] bg-[var(--color-surface)] p-2 font-mono text-sm text-[var(--color-text-primary)]"
            />
          </div>
        )}
        <label
          className="mb-1 block text-xs font-semibold text-[var(--color-text-primary)]"
          htmlFor="lifecycle-reason"
        >
          {reasonRequired ? 'Reason (required)' : 'Reason (optional)'}
        </label>
        <textarea
          id="lifecycle-reason"
          data-testid="lifecycle-reason-input"
          value={reason}
          rows={3}
          onChange={(e) => setReason(e.target.value)}
          placeholder={
            reasonRequired
              ? 'What needs to change, and why?'
              : typedRequired
                ? 'Recorded against this document permanently'
                : 'Anything the others should know'
          }
          className="w-full rounded-md border border-[var(--color-border-field)] bg-[var(--color-surface)] p-2 text-[13px] text-[var(--color-text-primary)]"
        />
      </ConfirmDialog>

      {/* Taking ownership is a permission grant, so it gets an ask that says so
          in words — "you become the owner" and "this is recorded" — rather than
          a bare "are you sure". It is never reached except from the button. */}
      <ConfirmDialog
        open={confirmClaim}
        tone="caution"
        title={`Take ownership of “${docLabel}”?`}
        body={
          'You become the owner of this document. Owner-only actions — submitting it for review, ' +
          'reopening it after approval — become yours, and nobody else can claim it afterwards. ' +
          'The claim is recorded against your name.'
        }
        confirmLabel="Take ownership"
        cancelLabel="Leave it unowned"
        onConfirm={() => { setConfirmClaim(false); onClaimOwnership?.(); }}
        onCancel={() => setConfirmClaim(false)}
      />

      {/*
        WHY this is a component and not `window.confirm`, here, for the Delete
        ask in DocumentListPage, and for the finalize ask above (which used to
        live in DocumentEditorPage, against the CRDT status, and now sits with
        the real transition): the native dialog freezes the whole tab, cannot be
        themed (it stays light on a dark document and is chrome, not app), and
        announces itself as "localhost:15174 says" — so the most prominent text
        on screen is the origin rather than what is about to be destroyed. It
        also gives one line, which is not enough room to say what is lost.

        ConfirmDialog renders through a portal, so living inside <header> costs
        nothing. Cancel is rendered FIRST in its footer, which is what makes it
        the element Modal autofocuses — Enter on a reflex cannot empty the
        document.
      */}
      <ConfirmDialog
        open={confirmClear}
        tone="destructive"
        title={`Clear “${docLabel}”?`}
        body={
          'Every section and everything written in it is removed — for everyone in the document, ' +
          'not just on your screen. There is no undo; the only way back is restoring an earlier ' +
          'version from History.'
        }
        confirmLabel="Clear document"
        cancelLabel="Keep content"
        onConfirm={() => { setConfirmClear(false); onClearDocument(); }}
        onCancel={() => setConfirmClear(false)}
      />
    </header>
  );
}
