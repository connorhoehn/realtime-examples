// frontend/src/components/doc-editor/ReviewMode.tsx
//
// Continuous scrollable review mode (DocuSign + Git MR style).
// Shows all sections in a read-only rendered format with per-section
// review acknowledgement, progress tracking, and reviewer badges.
//
// The Cancel/Change text links (below) are `<Button variant="link">` as of
// ui-components 2.351.0 — the variant that skips the boxed control's border,
// background and fixed padding and inherits the surrounding font size. The
// per-link `text-*` classes stay: `link` paints `text-primary`, and these
// rows want the secondary/info wording they already had.

import { useState, type CSSProperties } from 'react';
import type { XmlFragment } from 'yjs';
import * as Y from 'yjs';
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import type { Section, Participant, CommentThread, SectionReview } from '../../types/document';
import { TiptapEditor, type CollaborationProvider } from '@connorhoehn/realtime-modules/adapters/tiptap';
import {
  Avatar,
  Button,
  Card,
  Chip,
  EmptyState,
  Inline,
  Stack,
  StatusPill,
  Textarea,
  type ChipTone,
  type StatusPillState,
} from '@connorhoehn/ui-components/shared';
import SectionComments from './SectionComments';
import { getRenderer } from '../../renderers';
import DefaultRenderer from '../../renderers/default/DefaultRenderer';

/** Local `cn` — this file has no shared classname-merge util (per-file, not
 * a new cross-app dependency); `clsx` + `tailwind-merge` are already direct
 * deps (ui-components uses the same pair internally). */
function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

interface ReviewModeProps {
  sections: Section[];
  participants: Participant[];
  userId: string;
  getSectionFragment: (sectionId: string) => XmlFragment | null;
  ydoc: Y.Doc;
  provider: CollaborationProvider | null;
  sectionReviews: Record<string, SectionReview[]>;
  reviewSection: (sectionId: string, status: SectionReview['status'], comment?: string) => void;
  comments?: Record<string, CommentThread[]>;
  onAddComment?: (sectionId: string, text: string, parentCommentId?: string | null) => void;
  onResolveThread?: (sectionId: string, commentId: string) => void;
  onUnresolveThread?: (sectionId: string, commentId: string) => void;
  onSectionFocus?: (sectionId: string) => void;
}

// ---------------------------------------------------------------------------
// Tone mapping
// ---------------------------------------------------------------------------

/** Section-type badge → Chip tone. */
const typeBadgeTone: Record<Section['type'], ChipTone> = {
  summary: 'info',
  tasks: 'warning',
  decisions: 'accent',
  notes: 'neutral',
  custom: 'purple',
};

interface StatusStyle { label: string; color: string; bg: string; icon: string }

const statusConfig: Record<SectionReview['status'], StatusStyle> = {
  approved: { label: 'Approved', color: '#166534', bg: '#dcfce7', icon: '✓' },
  reviewed: { label: 'Reviewed', color: 'var(--color-text-primary, #374151)', bg: '#f3f4f6', icon: '—' },
  changes_requested: { label: 'Changes Requested', color: '#92400e', bg: '#fef3c7', icon: '!' },
};

/**
 * This file is an app-local FORK of `@connorhoehn/ui-components`'s
 * `doc-editor/ReviewMode` — the fork exists because the app grew review
 * features (the required "what needs to change?" reason form, per-verdict
 * reason blocks, reasons repeated in the summary) ahead of the library.
 * `statusStyle()` below is the library's guard
 * (`ui-components/src/components/doc-editor/ReviewMode.tsx`) ported back:
 * same behaviour.
 *
 * `SectionReview['status']` is a compile-time union, but reviews arrive from
 * the Yjs `sectionReviews` map (whatever a peer wrote) or from the host's
 * reviews API — which validates nothing beyond "status is truthy"
 * (`platform-api/src/routes/sectionReviews.ts`). A peer on a build that knows
 * a fourth status (say the lifecycle module's `in_review`) writes it and this
 * one reads it back. Every `statusConfig[…]` use was a bare property read, so
 * one unmapped status threw a TypeError inside `sections.map`, blanking the
 * ENTIRE review view: every other section, the progress bar and the comment
 * threads went with it.
 *
 * Unknown statuses render AS themselves — the raw string, in neutral tokens —
 * rather than disappearing or being relabelled as one of the three known ones.
 */
function statusStyle(status: SectionReview['status']): StatusStyle {
  return (
    statusConfig[status] ?? {
      label: String(status ?? 'Unknown'),
      color: 'var(--color-text-secondary, #6b7280)',
      bg: 'var(--color-surface-hover, #f3f4f6)',
      icon: '•',
    }
  );
}

/** Same trust boundary as `statusStyle()` — an unmapped status degrades the
 * COLOUR only (to neutral), never throws and never hides the review. */
function statusTone(status: SectionReview['status']): StatusPillState {
  switch (status) {
    case 'approved':
      return 'success';
    case 'changes_requested':
      return 'warning';
    default:
      return 'neutral';
  }
}

/** Left-edge accent for a section card / verdict block. Bounded to the three
 * known tones, so a plain token class — never a computed colour — is enough. */
function borderToneClass(tone: StatusPillState): string {
  if (tone === 'success') return 'border-l-success';
  if (tone === 'warning') return 'border-l-warning';
  return 'border-l-border-emphasis';
}

/** Solid CSS variable for a tone — for the reviewer-avatar circles, which
 * need an actual colour value (`Avatar`'s `color` prop), not a class. */
function toneSolidVar(tone: StatusPillState): string {
  if (tone === 'success') return 'var(--color-success)';
  if (tone === 'warning') return 'var(--color-warning)';
  return 'var(--color-neutral)';
}

function deriveInitials(name: string): string {
  return name.split(' ').map((w) => w[0]).join('').toUpperCase().slice(0, 2);
}

type ItemStatus = Section['items'][number]['status'];

function itemStatusClasses(status: ItemStatus): { dot: string; text: string } {
  if (status === 'acked') return { dot: 'bg-success', text: 'text-success-fg' };
  if (status === 'rejected') return { dot: 'bg-danger', text: 'text-danger-fg' };
  if (status === 'done') return { dot: 'bg-text-tertiary', text: 'text-text-tertiary' };
  return { dot: 'bg-border-emphasis', text: 'text-text-tertiary' };
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export default function ReviewMode({
  sections,
  participants,
  userId,
  getSectionFragment,
  ydoc,
  provider,
  sectionReviews,
  reviewSection,
  comments,
  onAddComment,
  onResolveThread,
  onUnresolveThread,
  onSectionFocus,
}: ReviewModeProps) {
  // Track which sections have the "change review" form open
  const [changingReview, setChangingReview] = useState<Record<string, boolean>>({});

  // Rejection is the one verdict the author cannot act on without knowing WHY:
  // "Changes Requested" with no text leaves them guessing at what to change, so
  // the button opens a reason form instead of submitting, and the form refuses
  // to submit empty. Approve/Reviewed need no such gate — there is nothing to
  // act on, so a reason there is a courtesy, not a requirement.
  const [reasonDrafts, setReasonDrafts] = useState<Record<string, string>>({});
  const [reasonOpen, setReasonOpen] = useState<Record<string, boolean>>({});

  const closeReason = (sectionId: string) => {
    setReasonOpen((prev) => ({ ...prev, [sectionId]: false }));
    setReasonDrafts((prev) => ({ ...prev, [sectionId]: '' }));
  };

  const submitChangesRequested = (sectionId: string) => {
    const reason = (reasonDrafts[sectionId] ?? '').trim();
    if (!reason) return;
    reviewSection(sectionId, 'changes_requested', reason);
    closeReason(sectionId);
    setChangingReview((prev) => ({ ...prev, [sectionId]: false }));
  };

  // Count how many sections the current user has reviewed
  const reviewedByMe = sections.filter((s) => {
    const reviews = sectionReviews[s.id] ?? [];
    return reviews.some((r) => r.userId === userId);
  }).length;

  // Collect all unique reviewers across the document
  const allReviewers = new Map<string, {
    displayName: string;
    statuses: SectionReview['status'][];
    reasons: Array<{ sectionTitle: string; comment: string }>;
  }>();
  for (const s of sections) {
    for (const r of sectionReviews[s.id] ?? []) {
      const entry = allReviewers.get(r.userId) ?? { displayName: r.displayName, statuses: [], reasons: [] };
      entry.statuses.push(r.status);
      if (r.comment && r.comment.trim()) {
        entry.reasons.push({ sectionTitle: s.title, comment: r.comment.trim() });
      }
      allReviewers.set(r.userId, entry);
    }
  }

  const pct = sections.length > 0 ? Math.round((reviewedByMe / sections.length) * 100) : 0;

  if (sections.length === 0) {
    return <EmptyState size="md" title="No sections to review." />;
  }

  return (
    <div data-testid="review-mode" className="mx-auto max-w-[800px]">
      {/* Progress bar */}
      <div data-testid="review-progress" className="mb-6">
        <div className="mb-1 flex justify-between text-[13px] text-text-secondary">
          <span data-testid="review-progress-text">{reviewedByMe} of {sections.length} sections reviewed by you</span>
          <span data-testid="review-progress-pct">{pct}%</span>
        </div>
        <div className="h-2 overflow-hidden rounded bg-surface-emphasis">
          <div
            className={cn(
              'h-full w-[var(--pct)] rounded transition-[width] duration-300 ease-in-out',
              reviewedByMe === sections.length ? 'bg-success' : 'bg-info',
            )}
            style={{ '--pct': `${pct}%` } as CSSProperties}
          />
        </div>
      </div>

      {/* Sections */}
      <Stack gap="xl">
        {sections.map((section) => {
          const fragment = getSectionFragment(section.id);
          const reviews = sectionReviews[section.id] ?? [];
          const myReview = reviews.find((r) => r.userId === userId);
          const otherReviews = reviews.filter((r) => r.userId !== userId);
          const sectionParticipants = participants.filter((p) => p.currentSectionId === section.id);
          const isChanging = changingReview[section.id] ?? false;
          const accentClass = myReview ? borderToneClass(statusTone(myReview.status)) : 'border-l-border-field';
          // Section types with a dedicated ack-mode renderer (checklist,
          // decisions, tasks, file-upload, diagram, link-block, rich-text)
          // dispatch through the registry, same as ReaderSectionCard —
          // otherwise every section fell through to the raw Tiptap + plain
          // task-item list below regardless of type.
          const CustomAck = getRenderer(section.sectionType ?? section.type, 'ack');
          const hasCustomAck = !!CustomAck && CustomAck !== DefaultRenderer;

          return (
            <div
              key={section.id}
              id={`section-${section.id}`}
              data-testid={`review-section-${section.id}`}
              className={cn('rounded-lg border border-border bg-surface p-5 border-l-[3px]', accentClass)}
              onMouseEnter={() => onSectionFocus?.(section.id)}
            >
              {/* Header */}
              <div className="mb-1 flex items-center gap-2">
                <h3 className="m-0 flex-1 text-lg font-bold text-text-primary">
                  {section.title}
                </h3>
                <Chip tone={typeBadgeTone[section.type] ?? 'accent'} size="xs">
                  {section.sectionType ?? section.type}
                </Chip>
              </div>

              {hasCustomAck && CustomAck ? (
                <div className={section.items.length > 0 || (comments?.[section.id]?.length ?? 0) > 0 ? 'mb-4' : 'mb-2'}>
                  <CustomAck
                    section={section}
                    viewMode="ack"
                    editable={false}
                    fragment={fragment}
                    ydoc={ydoc}
                    provider={provider}
                  />
                </div>
              ) : (
                <>
                  {/* Rich-text content (read-only) */}
                  {fragment && (
                    <div className={section.items.length > 0 ? 'mb-4' : 'mb-2'}>
                      <TiptapEditor
                        fragment={fragment}
                        ydoc={ydoc}
                        provider={provider}
                        user={{ name: '', color: '' }}
                        editable={false}
                        sectionId={section.id}
                      />
                    </div>
                  )}

                  {/* No content */}
                  {!fragment && section.items.length === 0 && (
                    <EmptyState size="sm" title="This section has no content." />
                  )}

                  {/* Task items list */}
                  {section.items.length > 0 && (
                    <div className="mb-3">
                      {section.items.map((item) => {
                        const itemStatus = itemStatusClasses(item.status);
                        return (
                          <div key={item.id} className="flex items-start gap-2 border-b border-border-subtle py-1.5 text-sm">
                            <span className={cn('mt-[5px] inline-block h-2 w-2 shrink-0 rounded-full', itemStatus.dot)} />
                            <div className="flex-1">
                              <span className="text-text-primary">{item.text}</span>
                              {item.assignee && (
                                <span className="ml-2 text-xs text-text-secondary">
                                  — {item.assignee}
                                </span>
                              )}
                              {item.priority && item.priority !== 'medium' && (
                                <Chip tone={item.priority === 'high' ? 'danger' : 'success'} size="xs" className="ml-1.5">
                                  {item.priority}
                                </Chip>
                              )}
                            </div>
                            <span className={cn('shrink-0 text-[11px] font-semibold capitalize', itemStatus.text)}>
                              {item.status}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </>
              )}

              {/* Review action bar */}
              <Inline align="center" gap="sm" className="border-t border-border-subtle pb-1 pt-2.5">
                {(!myReview || isChanging) ? (
                  <>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      data-testid={`section-${section.id}-review-reviewed`}
                      onClick={() => {
                        reviewSection(section.id, 'reviewed');
                        closeReason(section.id);
                        setChangingReview((prev) => ({ ...prev, [section.id]: false }));
                      }}
                    >
                      Mark Reviewed
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      className="border-success-border bg-success-bg text-success-fg hover:bg-success-border"
                      data-testid={`section-${section.id}-review-approved`}
                      onClick={() => {
                        reviewSection(section.id, 'approved');
                        closeReason(section.id);
                        setChangingReview((prev) => ({ ...prev, [section.id]: false }));
                      }}
                    >
                      Approve
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      className="border-warning-border bg-warning-bg text-warning-fg hover:bg-warning-border"
                      data-testid={`section-${section.id}-review-changes-requested`}
                      onClick={() => setReasonOpen((prev) => ({ ...prev, [section.id]: true }))}
                    >
                      Request Changes
                    </Button>
                    {isChanging && (
                      <Button
                        variant="link"
                        data-testid={`section-${section.id}-cancel-change`}
                        onClick={() => {
                          closeReason(section.id);
                          setChangingReview((prev) => ({ ...prev, [section.id]: false }));
                        }}
                        className="text-xs text-text-secondary underline"
                      >
                        Cancel
                      </Button>
                    )}
                  </>
                ) : (
                  <>
                    <span data-testid={`section-${section.id}-status`} data-status={myReview.status}>
                      <StatusPill
                        state={statusTone(myReview.status)}
                        label={statusStyle(myReview.status).label}
                        icon={statusStyle(myReview.status).icon}
                        size="sm"
                      />
                    </span>
                    <span className="text-xs text-text-secondary">
                      by you &middot; {new Date(myReview.timestamp).toLocaleString(undefined, {
                        month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
                      })}
                    </span>
                    <Button
                      variant="link"
                      data-testid={`section-${section.id}-change-review`}
                      onClick={() => setChangingReview((prev) => ({ ...prev, [section.id]: true }))}
                      className="text-xs text-info underline"
                    >
                      Change
                    </Button>
                  </>
                )}

                {/* Other reviewers as avatar badges */}
                {otherReviews.length > 0 && (
                  <Inline gap="xs" align="center" className="ml-auto">
                    {otherReviews.map((r) => {
                      const tone = statusTone(r.status);
                      const label = statusStyle(r.status).label;
                      return (
                        <Avatar
                          key={r.userId}
                          name={r.displayName}
                          initials={deriveInitials(r.displayName)}
                          color={toneSolidVar(tone)}
                          size={26}
                          title={r.comment ? `${r.displayName}: ${label} — ${r.comment}` : `${r.displayName}: ${label}`}
                          className="text-[10px]"
                        />
                      );
                    })}
                  </Inline>
                )}

                {/* Viewing participants */}
                {sectionParticipants.length > 0 && (
                  <Inline gap="xs" align="center" className={otherReviews.length > 0 ? undefined : 'ml-auto'}>
                    <span className="text-[11px] text-text-tertiary">Viewing:</span>
                    {sectionParticipants.map((p) => (
                      <Avatar
                        key={p.clientId}
                        name={p.displayName}
                        initials={deriveInitials(p.displayName)}
                        color={p.color}
                        size={22}
                        title={p.displayName}
                        className="text-[9px]"
                      />
                    ))}
                  </Inline>
                )}
              </Inline>

              {/* Reason form — only path to "Changes Requested" */}
              {reasonOpen[section.id] && (
                <Card
                  padding="none"
                  data-testid={`section-${section.id}-reason-form`}
                  className="mt-2 rounded-md border-warning-border bg-warning-bg px-3 py-2.5"
                >
                  <label
                    htmlFor={`reason-${section.id}`}
                    className="mb-1.5 block text-xs font-semibold text-warning-fg"
                  >
                    What needs to change? (required)
                  </label>
                  <Textarea
                    id={`reason-${section.id}`}
                    data-testid={`section-${section.id}-reason-input`}
                    value={reasonDrafts[section.id] ?? ''}
                    onChange={(e) => setReasonDrafts((prev) => ({ ...prev, [section.id]: e.target.value }))}
                    rows={3}
                    placeholder="Explain what the author needs to fix…"
                    className="border-warning-border bg-surface"
                  />
                  <Inline gap="sm" align="center" className="mt-2">
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      disabled={!(reasonDrafts[section.id] ?? '').trim()}
                      onClick={() => submitChangesRequested(section.id)}
                      data-testid={`section-${section.id}-reason-submit`}
                      className="border-warning-border bg-warning-bg text-warning-fg hover:bg-warning-border"
                    >
                      Submit Request
                    </Button>
                    <Button
                      variant="link"
                      data-testid={`section-${section.id}-reason-cancel`}
                      onClick={() => closeReason(section.id)}
                      className="text-xs text-text-secondary underline"
                    >
                      Cancel
                    </Button>
                  </Inline>
                </Card>
              )}

              {/* Verdict reasons — a captured reason nobody reads is the same
                  bug one step later, so every review carrying one shows it
                  here, next to the section it is about. */}
              {reviews.some((r) => r.comment && r.comment.trim()) && (
                <Stack gap="xs" className="mt-2">
                  {reviews
                    .filter((r) => r.comment && r.comment.trim())
                    .map((r) => {
                      const tone = statusTone(r.status);
                      return (
                        <Card
                          key={r.userId}
                          padding="none"
                          data-testid={`section-${section.id}-reason-${r.userId}`}
                          className={cn('rounded-md border-l-[3px] bg-surface-panel px-2.5 py-2 text-sm', borderToneClass(tone))}
                        >
                          <Inline gap="xs" align="baseline">
                            <span className="font-semibold text-text-primary">
                              {r.userId === userId ? 'You' : r.displayName}
                            </span>
                            <StatusPill state={tone} label={statusStyle(r.status).label} size="sm" />
                          </Inline>
                          <div className="mt-0.5 text-text-primary">{r.comment}</div>
                        </Card>
                      );
                    })}
                </Stack>
              )}

              {/* Comments */}
              {onAddComment && (
                <SectionComments
                  comments={comments?.[section.id] ?? []}
                  onAddComment={(text, parentCommentId) => onAddComment(section.id, text, parentCommentId)}
                  participants={participants}
                  onResolveThread={onResolveThread ? (commentId) => onResolveThread(section.id, commentId) : undefined}
                  onUnresolveThread={onUnresolveThread ? (commentId) => onUnresolveThread(section.id, commentId) : undefined}
                />
              )}
            </div>
          );
        })}
      </Stack>

      {/* Document review summary */}
      {allReviewers.size > 0 && (
        <Card
          padding="none"
          data-testid="review-summary"
          className="mt-8 rounded-lg bg-surface-panel px-5 py-4"
        >
          <h4 className="m-0 mb-3 text-sm font-bold text-text-secondary">
            Document Review Summary
          </h4>
          <Stack gap="sm">
            {Array.from(allReviewers.entries()).map(([uid, entry]) => {
              const approvedCount = entry.statuses.filter((s) => s === 'approved').length;
              const changesCount = entry.statuses.filter((s) => s === 'changes_requested').length;
              const reviewedCount = entry.statuses.filter((s) => s === 'reviewed').length;
              return (
                <div key={uid}>
                  <Inline align="center" gap="sm" className="text-[13px]">
                    <span className="min-w-[100px] font-semibold text-text-primary">
                      {entry.displayName}{uid === userId ? ' (you)' : ''}
                    </span>
                    <span className="text-text-secondary">
                      {entry.statuses.length} of {sections.length} sections
                    </span>
                    {approvedCount > 0 && (
                      <StatusPill state="success" label={`${approvedCount} approved`} size="sm" />
                    )}
                    {reviewedCount > 0 && (
                      <StatusPill state="neutral" label={`${reviewedCount} reviewed`} size="sm" />
                    )}
                    {changesCount > 0 && (
                      <StatusPill state="warning" label={`${changesCount} changes requested`} size="sm" />
                    )}
                  </Inline>
                  {entry.reasons.length > 0 && (
                    <div
                      data-testid={`review-summary-reasons-${uid}`}
                      className="ml-[110px] mt-1 flex flex-col gap-0.5"
                    >
                      {entry.reasons.map((rr, i) => (
                        <div key={i} className="text-xs text-text-secondary">
                          <span className="font-semibold">{rr.sectionTitle}:</span> {rr.comment}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </Stack>
        </Card>
      )}
    </div>
  );
}
