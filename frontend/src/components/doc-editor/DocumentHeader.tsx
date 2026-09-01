// frontend/src/components/doc-editor/DocumentHeader.tsx
//
// Header bar with title, status, mode selector, participants, and export menu.

import { useState } from 'react';
import { Banner, Button, ConfirmDialog, StatusPill } from '@connorhoehn/ui-components';
import type { ViewMode, DocumentMeta, Participant } from '../../types/document';
import type {
  DocumentLifecycleStatus,
  LegacyFinalClaim,
  LifecycleAction,
  LifecycleFailureKind,
} from '../../hooks/useDocumentLifecycle';
import ParticipantAvatars from './ParticipantAvatars';

/** The subset of the hook's failure the header needs to render. */
export interface LifecycleErrorView {
  kind: LifecycleFailureKind;
  message: string;
}

interface DocumentHeaderProps {
  meta: DocumentMeta;
  mode: ViewMode;
  onModeChange: (mode: ViewMode) => void;
  participants: Participant[];
  onUpdateMeta: (patch: Partial<DocumentMeta>) => void;
  onExport: (format: 'markdown' | 'pdf' | 'json') => void;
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

const headerStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  padding: '0.5rem 1rem',
  background: 'var(--color-surface, #fff)',
  borderBottom: '1px solid var(--color-border, #e5e7eb)',
  flexShrink: 0,
  gap: 6,
  position: 'sticky',
  top: 53,
  zIndex: 34,
};

const centerStyle: React.CSSProperties = {
  display: 'flex',
  gap: 4,
};

const titleInput: React.CSSProperties = {
  fontSize: 16,
  fontWeight: 600,
  border: '1px solid transparent',
  borderRadius: 4,
  padding: '4px 8px',
  outline: 'none',
  background: 'transparent',
  fontFamily: 'inherit',
  minWidth: 180,
  color: 'var(--color-text-primary, #111827)',
};

// `statusBadge` used to live here, mapping the Y.Doc's draft/review/final onto
// pill colours. It is gone with the CRDT status itself: the header renders the
// server's status through ui-components' StatusPill, and there is no second
// status left to paint.

const modeLabels: { mode: ViewMode; label: string }[] = [
  { mode: 'editor', label: 'Editor' },
  { mode: 'ack', label: 'Review' },
  { mode: 'reader', label: 'Read' },
];

const modeBtnStyle = (active: boolean): React.CSSProperties => ({
  padding: '6px 14px',
  fontSize: 13,
  fontWeight: 600,
  border: '1px solid var(--color-border-field, #d1d5db)',
  borderRadius: 6,
  cursor: 'pointer',
  background: active ? '#3b82f6' : 'var(--color-surface, #fff)',
  color: active ? '#fff' : 'var(--color-text-primary, #374151)',
  fontFamily: 'inherit',
});

const exportBtnStyle: React.CSSProperties = {
  padding: '6px 12px',
  fontSize: 13,
  fontWeight: 500,
  border: '1px solid var(--color-border-field, #d1d5db)',
  borderRadius: 6,
  background: 'var(--color-surface, #fff)',
  color: 'var(--color-text-primary, #374151)',
  cursor: 'pointer',
  fontFamily: 'inherit',
  position: 'relative',
};

const dropdownStyle: React.CSSProperties = {
  position: 'absolute',
  top: '100%',
  right: 0,
  marginTop: 4,
  background: 'var(--color-surface, #fff)',
  border: '1px solid var(--color-border, #e5e7eb)',
  borderRadius: 6,
  boxShadow: '0 4px 12px rgba(0,0,0,0.1)',
  zIndex: 50,
  minWidth: 140,
  overflow: 'hidden',
};

const dropdownItem: React.CSSProperties = {
  display: 'block',
  width: '100%',
  padding: '8px 14px',
  fontSize: 13,
  border: 'none',
  background: 'transparent',
  color: 'var(--color-text-primary, #374151)',
  textAlign: 'left',
  cursor: 'pointer',
  fontFamily: 'inherit',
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
  participants,
  onUpdateMeta,
  onExport,
  onToggleHistory,
  onToggleVideoCall,
  onToggleVideoHistory,
  isCallActive,
  callVariant,
  callLabel,
  onClearDocument,
  onJumpToUser,
  sections,
  onToggleMyItems,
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
    <header data-testid="document-header" style={headerStyle}>
      {/* Row 1: breadcrumb + title + status + participants */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          {onBack && (
            <button onClick={onBack} style={{
              background: 'none', border: 'none', color: '#3b82f6',
              cursor: 'pointer', fontSize: 13, padding: '2px 0',
              display: 'flex', alignItems: 'center', gap: 4,
              fontFamily: 'inherit',
            }}>
              &larr; Documents
            </button>
          )}
          <input
            style={titleInput}
            value={meta.title}
            placeholder="Untitled document"
            onChange={(e) => onUpdateMeta({ title: e.target.value })}
            onFocus={(e) => {
              (e.target as HTMLInputElement).style.borderColor = '#3b82f6';
            }}
            onBlur={(e) => {
              (e.target as HTMLInputElement).style.borderColor = 'transparent';
            }}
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
            <span style={{ fontSize: 11, color: 'var(--color-text-tertiary, #94a3b8)', fontStyle: 'italic' }}>
              Auto-saved
            </span>
          )}
          {meta.updatedAt && (
            <span style={{ fontSize: 11, color: 'var(--color-text-tertiary, #94a3b8)' }}>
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
            <span style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              fontSize: 11,
              fontWeight: 600,
              padding: '2px 10px',
              borderRadius: 9999,
              background: 'var(--color-surface-hover, #f3f4f6)',
              color: 'var(--color-text-secondary, #6b7280)',
            }}>
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
              </svg>
              {commentCount}
            </span>
          )}
        </div>
        {participants.length > 0 && (
          <ParticipantAvatars participants={participants} sections={sections} onJumpToUser={onJumpToUser} onFollowUser={onFollowUser} followingUserId={followingUserId} />
        )}
      </div>

      {/* Row 2: mode selector + actions */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 4 }}>
        <div style={centerStyle}>
          {modeLabels.map(({ mode: m, label }) => (
            <button
              key={m}
              type="button"
              data-testid={`mode-btn-${m}`}
              style={modeBtnStyle(mode === m)}
              onClick={() => onModeChange(m)}
            >
              {label}
            </button>
          ))}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>

          {/* My Items — always visible */}
          <button type="button" style={exportBtnStyle} onClick={onToggleMyItems}>
            My Items{myItemCount ? ` (${myItemCount})` : ''}
          </button>

          {/* Share into the room's feed.

              WHY absent rather than disabled when there is no room: a greyed
              "Share" is a promise the page cannot keep — the reader has to
              guess whether it is broken, still loading, or needs a permission
              they don't have. Off a document opened outside any room the
              honest answer is that this action does not apply here, and the
              way a toolbar says that is by not showing it. The page therefore
              passes no handler at all when `canShare` is false.

              The label names the destination for the same reason: "Share"
              alone doesn't say where the page is about to be posted, and the
              room is the whole point of the action. */}
          {onShareToRoom && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <button
                type="button"
                data-testid="share-to-room-btn"
                style={{ ...exportBtnStyle, opacity: sharingToRoom ? 0.6 : 1, cursor: sharingToRoom ? 'default' : 'pointer' }}
                disabled={sharingToRoom}
                onClick={onShareToRoom}
                title={shareRoomName ? `Post a link to this document in ${shareRoomName}` : 'Post a link to this document in the room'}
              >
                {/* `sharing` is mirrored here as well as guarded in the hook:
                    the ref stops a double post, but only the label stops the
                    user believing the first click missed. */}
                {sharingToRoom ? 'Sharing…' : `Share to #${shareRoomName ?? 'room'}`}
              </button>
              {shareStatus && (
                <span
                  role="status"
                  data-testid="share-to-room-status"
                  data-tone={shareStatus.tone}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    fontSize: 12,
                    color: shareStatus.tone === 'error'
                      ? 'var(--color-danger-fg, #dc2626)'
                      : 'var(--color-success-fg, #166534)',
                  }}
                >
                  {shareStatus.text}
                  {shareStatus.tone === 'error' && onDismissShareStatus && (
                    <button
                      type="button"
                      aria-label="Dismiss share error"
                      onClick={onDismissShareStatus}
                      style={{
                        border: 'none', background: 'transparent', cursor: 'pointer',
                        color: 'inherit', fontSize: 12, padding: 0, fontFamily: 'inherit',
                      }}
                    >
                      ✕
                    </button>
                  )}
                </span>
              )}
            </div>
          )}

          {/* Call control. Lives HERE rather than on its own row beneath the
              header: a lone full-width row left a band of dead space between
              the header and the document and read as a stray control instead
              of part of this action group. */}
          {onToggleVideoCall && (() => {
            // Default from the legacy boolean so callers that pass only
            // `isCallActive` are byte-identical to before.
            const variant = callVariant ?? (isCallActive ? 'active' : 'idle');
            const tone =
              variant === 'active'
                ? { background: 'var(--color-success-bg, #dcfce7)', color: 'var(--color-success-fg, #166534)', border: '1px solid var(--color-success-border, #86efac)' }
                : variant === 'available'
                  // Offered, not running — reads as available rather than dead,
                  // which is the state the boolean could never express.
                  ? { background: 'var(--color-info-bg, #eff6ff)', color: 'var(--color-info-fg, #1d4ed8)', border: '1px solid var(--color-info-border, #bfdbfe)' }
                  : {};
            return (
              <button
                type="button"
                style={{ ...exportBtnStyle, ...tone }}
                onClick={onToggleVideoCall}
                aria-pressed={variant === 'active'}
                data-call-variant={variant}
                data-testid="doc-call-button"
              >
                {callLabel ?? (variant === 'active' ? 'In Call' : 'Call')}
              </button>
            );
          })()}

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
          <div style={{ position: 'relative' }}>
            <button
              type="button"
              style={{ ...exportBtnStyle, letterSpacing: 1 }}
              onClick={() => setShowMore((v) => !v)}
              title="More actions"
            >
              ⋯
            </button>
            {showMore && (
              <div style={{ ...dropdownStyle, right: 0, minWidth: 160 }}>
                <button type="button" style={dropdownItem} onClick={() => { onToggleHistory(); setShowMore(false); }}
                  onMouseEnter={(e) => { (e.target as HTMLElement).style.background = '#f3f4f6'; }}
                  onMouseLeave={(e) => { (e.target as HTMLElement).style.background = 'transparent'; }}
                >
                  History
                </button>
                {onToggleVideoHistory && (pastCallsCount ?? 0) > 0 && (
                  <button type="button" style={dropdownItem} onClick={() => { onToggleVideoHistory(); setShowMore(false); }}
                    onMouseEnter={(e) => { (e.target as HTMLElement).style.background = '#f3f4f6'; }}
                    onMouseLeave={(e) => { (e.target as HTMLElement).style.background = 'transparent'; }}
                  >
                    Past Calls ({pastCallsCount})
                  </button>
                )}
                <div style={{ borderTop: '1px solid var(--color-border-subtle, #f1f5f9)', margin: '4px 0' }} />
                {(['markdown', 'pdf', 'json'] as const).map((fmt) => (
                  <button
                    key={fmt}
                    type="button"
                    style={dropdownItem}
                    onClick={() => { onExport(fmt); setShowMore(false); }}
                    onMouseEnter={(e) => { (e.target as HTMLElement).style.background = '#f3f4f6'; }}
                    onMouseLeave={(e) => { (e.target as HTMLElement).style.background = 'transparent'; }}
                  >
                    Export {fmt.charAt(0).toUpperCase() + fmt.slice(1)}
                  </button>
                ))}
                <div style={{ borderTop: '1px solid var(--color-border-subtle, #f1f5f9)', margin: '4px 0' }} />
                <button type="button"
                  style={{ ...dropdownItem, color: 'var(--color-danger-fg, #dc2626)' }}
                  data-testid="clear-document-btn"
                  onClick={() => { setShowMore(false); setConfirmClear(true); }}
                  onMouseEnter={(e) => { (e.target as HTMLElement).style.background = '#fff5f5'; }}
                  onMouseLeave={(e) => { (e.target as HTMLElement).style.background = 'transparent'; }}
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
