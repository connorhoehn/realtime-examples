// frontend/src/components/doc-editor/DocumentHeader.tsx
//
// Header bar with title, status, mode selector, participants, and export menu.

import { useState } from 'react';
import { ConfirmDialog } from '@connorhoehn/ui-components';
import type { ViewMode, DocumentMeta, Participant } from '../../types/document';
import type {
  DocumentLifecycleStatus,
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
  onFinalize?: () => void;
  onUnlock?: () => void;
  pastCallsCount?: number;

  // ---- Server-enforced review lifecycle ------------------------------------
  //
  // These come straight off useDocumentLifecycle. The header renders what the
  // SERVER says the caller may do and nothing else — there is deliberately no
  // client-side copy of the transition table or the role model here, because a
  // second copy of the rules is exactly what made the CRDT "Finalize" a lie.
  /** Server's current status. Rendered next to the CRDT badge, not merged with it. */
  lifecycleStatus?: DocumentLifecycleStatus;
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

const statusBadge = (status: DocumentMeta['status']): React.CSSProperties => {
  const colors: Record<string, { bg: string; text: string }> = {
    draft: { bg: 'var(--color-warning-bg, #fef3c7)', text: 'var(--color-warning-fg, #92400e)' },
    review: { bg: 'var(--color-info-bg, #dbeafe)', text: 'var(--color-info-fg, #1e40af)' },
    final: { bg: 'var(--color-success-bg, #d1fae5)', text: 'var(--color-success-fg, #065f46)' },
  };
  const c = colors[status] ?? colors.draft;
  return {
    display: 'inline-block',
    fontSize: 11,
    fontWeight: 600,
    padding: '2px 10px',
    borderRadius: 9999,
    background: c.bg,
    color: c.text,
  };
};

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
};

const lifecycleActionBlurb: Record<LifecycleAction, string> = {
  submit_for_review: 'The document goes to its designated reviewers, who are then expected to respond.',
  withdraw: 'The document goes back to draft and the reviewers stop being asked for a verdict.',
  approve: 'The document is signed off and becomes read-only until its owner reopens it.',
  request_changes: 'The document goes back to its owner with your objection attached.',
  revise: 'The document returns to draft so the requested changes can be made.',
  reopen: 'An approved document becomes editable again, and its sign-off no longer stands.',
};

/**
 * Actions that hand the document BACK to someone. The person on the other end
 * gets a decision they did not ask for, so "why" is not optional — the confirm
 * button stays disabled until there is one.
 */
const lifecycleReasonRequired: readonly LifecycleAction[] = ['request_changes'];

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
  onFinalize,
  onUnlock,
  pastCallsCount,
  onShareToRoom,
  shareRoomName,
  sharingToRoom,
  shareStatus,
  onDismissShareStatus,
  lifecycleStatus,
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
  const [confirmClaim, setConfirmClaim] = useState(false);

  const offeredActions = lifecycleActions ?? [];
  const reasonRequired = pendingAction != null && lifecycleReasonRequired.includes(pendingAction);
  const ownerless = isOwnerlessRefusal(lifecycleError);

  const closeLifecycleDialog = () => { setPendingAction(null); setReason(''); };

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
          <span style={statusBadge(meta.status)}>{meta.status}</span>
          {/* The server's status, shown SEPARATELY from the CRDT badge above.
              Merging them would hide the fact that one of the two is a value
              any connected client can set and the other is not. */}
          {lifecycleStatus && (
            <span
              data-testid="lifecycle-status"
              title="Review status, enforced by the server"
              style={{
                display: 'inline-block',
                fontSize: 11,
                fontWeight: 600,
                padding: '2px 10px',
                borderRadius: 9999,
                background: 'var(--color-surface-hover, #f3f4f6)',
                color: 'var(--color-text-secondary, #6b7280)',
              }}
            >
              {lifecycleStatus.replace(/_/g, ' ')}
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

          {/* Server-enforced lifecycle actions.

              Every button here exists because the server named it in
              `availableActions` for THIS caller; an action it did not offer is
              not rendered, disabled, or hinted at. That is the entire reason
              for asking the server instead of guessing locally.

              WHY THIS SITS BESIDE Finalize/Unlock RATHER THAN REPLACING THEM:
              the two vocabularies do not line up. Unlock maps cleanly onto the
              server's `reopen` (approved -> draft, owner-only), but Finalize
              has NO server equivalent — the server has no one-click route from
              draft to approved. It requires `submit_for_review` (owner) and
              then `approve` (a designated reviewer, once required reviews are
              satisfied), which is the whole point of the state machine. Wiring
              Finalize to either action would misdescribe what the button does.
              So the real controls are added and the CRDT pair is left running
              until the status field itself moves off the Y.Doc. */}
          {onLifecycleAction && (
            <div data-testid="lifecycle-actions" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              {lifecycleLoading && offeredActions.length === 0 && (
                <span
                  data-testid="lifecycle-loading"
                  style={{ fontSize: 12, color: 'var(--color-text-tertiary, #94a3b8)' }}
                >
                  Checking review status…
                </span>
              )}
              {offeredActions.map((action) => (
                <button
                  key={action}
                  type="button"
                  data-testid={`lifecycle-action-${action}`}
                  style={{ ...exportBtnStyle, opacity: lifecycleBusy ? 0.6 : 1 }}
                  disabled={lifecycleBusy}
                  onClick={() => { setReason(''); setPendingAction(action); }}
                >
                  {lifecycleActionLabels[action]}
                </button>
              ))}
              {/* Ownership is claimed ONLY here, by hand. See onClaimOwnership. */}
              {onClaimOwnership && (
                <button
                  type="button"
                  data-testid="claim-ownership-btn"
                  style={exportBtnStyle}
                  onClick={() => setConfirmClaim(true)}
                >
                  Take ownership
                </button>
              )}
            </div>
          )}

          {/* Finalize / Unlock */}
          {meta.status === 'final' ? (
            <button type="button" style={{ ...exportBtnStyle, background: 'var(--color-success-bg, #f0fdf4)', color: 'var(--color-success-fg, #065f46)', border: '1px solid var(--color-success-border, #86efac)' }} onClick={onUnlock}>
              Unlock
            </button>
          ) : (
            <button type="button" style={{ ...exportBtnStyle, background: 'var(--color-success-bg, #f0fdf4)', color: 'var(--color-success-fg, #065f46)', border: '1px solid var(--color-success-border, #86efac)' }} onClick={onFinalize}>
              Finalize
            </button>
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
        <div
          role="status"
          data-testid="lifecycle-error"
          data-kind={lifecycleError.kind}
          style={{
            display: 'flex',
            alignItems: 'flex-start',
            gap: 8,
            fontSize: 12,
            lineHeight: 1.4,
            color: lifecycleError.kind === 'conflict'
              ? 'var(--color-warning-fg, #92400e)'
              : 'var(--color-danger-fg, #dc2626)',
          }}
        >
          <span>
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
          {onDismissLifecycleError && (
            <button
              type="button"
              aria-label="Dismiss status error"
              data-testid="lifecycle-error-dismiss"
              onClick={onDismissLifecycleError}
              style={{
                border: 'none', background: 'transparent', cursor: 'pointer',
                color: 'inherit', fontSize: 12, padding: 0, fontFamily: 'inherit',
              }}
            >
              ✕
            </button>
          )}
        </div>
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
        tone={reasonRequired ? 'caution' : 'info'}
        title={pendingAction ? `${lifecycleActionLabels[pendingAction]} — “${docLabel}”?` : ''}
        body={pendingAction ? lifecycleActionBlurb[pendingAction] : ''}
        confirmLabel={pendingAction ? lifecycleActionLabels[pendingAction] : 'Confirm'}
        cancelLabel="Cancel"
        confirmDisabled={reasonRequired && reason.trim().length === 0}
        onConfirm={() => {
          const action = pendingAction;
          const text = reason.trim();
          closeLifecycleDialog();
          if (action) onLifecycleAction?.(action, text || undefined);
        }}
        onCancel={closeLifecycleDialog}
      >
        <label
          style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 }}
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
          placeholder={reasonRequired ? 'What needs to change, and why?' : 'Anything the others should know'}
          style={{
            width: '100%', fontFamily: 'inherit', fontSize: 13, padding: 8,
            borderRadius: 6, border: '1px solid var(--color-border-field, #d1d5db)',
            background: 'var(--color-surface, #fff)',
            color: 'var(--color-text-primary, #111827)',
          }}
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
        WHY this is a component and not `window.confirm`, here and for the
        Delete ask in DocumentListPage and the Finalize ask in
        DocumentEditorPage: the native dialog freezes the whole tab, cannot be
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
