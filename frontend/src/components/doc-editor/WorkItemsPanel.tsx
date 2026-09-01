// frontend/src/components/doc-editor/WorkItemsPanel.tsx
//
// The visible end of the loop: everything a spoken remark turned into, and the
// controls that make it land.
//
// Composition only. Every pixel comes from ui-components (ProposalCard, Card,
// Button, Chip, Select, EmptyState); the decisions live in useWorkItems. That
// split is what keeps "accept mutates the document" testable — the panel cannot
// fake success, because it only ever renders the outcome the hook hands back.
//
// WHY AN UNPLACED REMARK CAN STILL BE DRAFTED
//
// The first version of this panel gave "Draft a change" only to remarks that had
// been attached to a section, and offered unplaced ones nothing but a section
// picker and a dismiss button. That made the operator's own example — "update
// this document to have a different header" — unreachable: a remark about the
// document as a whole has no section, so it is unplaced BY CONSTRUCTION, and the
// only path to the one proposal shape that can change a header (`meta.title`)
// was locked behind filing it under a section it does not belong to.
//
// Being unplaced is not the same as being unactionable. `POST /propose` already
// handles a work item with no target section — it restricts the model to
// `meta.title`, which is exactly right for a document-level remark. So the draft
// action belongs on every remark, and filing under a section stays what it
// always was: optional, and the human's call.

import { useMemo } from 'react';
import {
  Button,
  Card,
  Chip,
  Select,
  EmptyState,
  ChangeReviewList,
  type ChangeReviewStatus,
  type ChangeReviewVerdict,
} from '@connorhoehn/ui-components';
import {
  ProposalCard,
  type ProposalApplyOutcome,
} from '@connorhoehn/ui-components/doc-editor';

import {
  useWorkItems,
  INBOX_SECTION_ID,
  type WorkItem,
  type UseWorkItemsOptions,
} from '../../hooks/useWorkItems';

export interface WorkItemsPanelProps extends UseWorkItemsOptions {
  onClose?: () => void;
  /**
   * The document's title, for the review header.
   *
   * Optional: the panel is mounted by a page that does not currently pass it,
   * and a missing title falls back to a neutral heading rather than inventing
   * one or printing the documentId at a reader.
   */
  documentTitle?: string;
}

type Section = { id: string; title: string };

/** What the proposal targets, in words a reader can check against the page. */
function targetLabel(item: WorkItem, sections: Section[]): string {
  const proposal = item.proposal;
  if (proposal?.kind === 'field') {
    if (proposal.change.path === 'meta.title') return 'Document title';
    const match = /^sections\.(.+)\.title$/.exec(proposal.change.path);
    if (match) {
      const section = sections.find((s) => s.id === match[1]);
      return `Title of “${section?.title ?? match[1]}”`;
    }
    return proposal.change.path;
  }
  if (proposal?.kind === 'prose') {
    const section = sections.find((s) => s.id === proposal.sectionId);
    return `Text of “${section?.title ?? proposal.sectionId}”`;
  }
  const section = sections.find((s) => s.id === item.sectionId);
  return section ? `“${section.title}”` : 'Unplaced';
}

function toStr(value: unknown): string {
  if (value === undefined || value === null) return '';
  return typeof value === 'string' ? value : JSON.stringify(value);
}

/**
 * What KIND of change this is, in the reviewer's words.
 *
 * Leads the card, so it has to be the thing a person would say out loud —
 * "Document title", not `meta.title`.
 */
function changeCategory(item: WorkItem, sections: Section[]): string {
  const proposal = item.proposal;
  if (proposal?.kind === 'field') {
    if (proposal.change.path === 'meta.title') return 'Document title';
    if (/^sections\..+\.title$/.test(proposal.change.path)) return 'Section title';
    return proposal.change.path;
  }
  if (proposal?.kind === 'prose') {
    const section = sections.find((s) => s.id === proposal.sectionId);
    return section ? `Body text — ${section.title}` : 'Body text';
  }
  return 'Change';
}

/**
 * WHERE the change lands, outermost first.
 *
 * A document-level field genuinely has no section, so it returns an empty path
 * and `ChangeLocation` renders "Document level" rather than a fake breadcrumb.
 */
function changePath(item: WorkItem, sections: Section[]): string[] {
  const proposal = item.proposal;
  if (proposal?.kind === 'field') {
    if (proposal.change.path === 'meta.title') return ['Header'];
    const match = /^sections\.(.+)\.title$/.exec(proposal.change.path);
    if (match) {
      const section = sections.find((s) => s.id === match[1]);
      return [section?.title ?? match[1] ?? '', 'Title'].filter(Boolean);
    }
    return proposal.change.path.split('.');
  }
  if (proposal?.kind === 'prose') {
    const section = sections.find((s) => s.id === proposal.sectionId);
    return [section?.title ?? proposal.sectionId];
  }
  return [];
}

/**
 * Verdict fields, read defensively.
 *
 * The verdict producer is a SEPARATE service still being built against the
 * shared `ChangeReviewVerdict` contract, so these keys may be absent from every
 * item on the wire today — and `useWorkItems`' `WorkItem` type does not declare
 * them. Reading them through a narrow cast means this surface renders the real
 * verdict the moment the backend starts sending one, and renders the honest
 * "not reviewed" state until then. It never invents one.
 */
type VerdictCarrier = {
  verdict?: ChangeReviewVerdict;
  verdictStatus?: ChangeReviewStatus;
  verdictError?: string;
  createdBy?: string;
};

function verdictOf(item: WorkItem): VerdictCarrier {
  const carrier = item as unknown as VerdictCarrier & { proposal?: VerdictCarrier };
  return {
    ...(carrier.verdict ?? carrier.proposal?.verdict
      ? { verdict: carrier.verdict ?? carrier.proposal?.verdict }
      : {}),
    ...(carrier.verdictStatus ? { verdictStatus: carrier.verdictStatus } : {}),
    ...(carrier.verdictError ? { verdictError: carrier.verdictError } : {}),
    ...(carrier.createdBy ? { createdBy: carrier.createdBy } : {}),
  };
}

/**
 * The proposal's revision, for staleness.
 *
 * `proposalId` is regenerated on every re-draft, so a verdict computed against
 * an older draft will not match the current one and renders as stale — which is
 * exactly the behaviour we want, and the reason this is passed rather than
 * omitted.
 */
function proposalRevision(item: WorkItem): string | undefined {
  return item.proposal?.proposalId;
}

function isUnplaced(item: WorkItem): boolean {
  return item.sectionId === INBOX_SECTION_ID || item.attachState === 'inbox';
}

/**
 * A remark that has not been turned into a proposal yet.
 *
 * The same card whether or not we managed to place it — the only difference is
 * the filing controls underneath. Deliberately NOT two components: the moment
 * "unplaced" gets its own layout, the actions available on it drift apart from
 * the placed one, which is precisely how the draft action went missing.
 */
function PendingRemark({
  item,
  sections,
  onPropose,
  onAttach,
  onDismiss,
}: {
  item: WorkItem;
  sections: Section[];
  onPropose: () => void;
  onAttach: (sectionId: string) => void;
  onDismiss: () => void;
}) {
  const unplaced = isUnplaced(item);
  const ranked = [...(item.candidates ?? [])].sort((a, b) => b.score - a.score);
  const rankedIds = new Set(ranked.map((c) => c.sectionId));
  const rest = sections.filter((s) => !rankedIds.has(s.id));
  const drafting = item.proposalStatus === 'drafting';

  return (
    <Card padding="sm" data-testid={`work-item-${item.itemId}`}>
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <Chip tone={unplaced ? 'neutral' : 'success'} size="sm" uppercase>
            {unplaced ? 'Unplaced' : targetLabel(item, sections)}
          </Chip>
          {item.capturedContext?.contextSplit && (
            <Chip tone="caution" size="sm" data-testid={`work-item-${item.itemId}-split`}>
              The screen moved while you spoke
            </Chip>
          )}
        </div>

        <blockquote className="border-l-2 border-border pl-2 text-sm italic text-text-primary">
          “{item.utterance ?? item.text}”
        </blockquote>

        {item.capturedContext?.reason && (
          <p className="text-xs text-text-tertiary">{item.capturedContext.reason}</p>
        )}

        {item.proposalError && (
          <div
            className="rounded border border-warning-border bg-warning-bg px-2 py-1.5 text-xs text-warning-fg"
            data-testid={`work-item-${item.itemId}-draft-error`}
          >
            {item.proposalError}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="primary"
            disabled={drafting}
            onClick={onPropose}
            data-testid={`work-item-${item.itemId}-propose`}
          >
            {drafting ? 'Drafting…' : 'Draft a change'}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={onDismiss}
            data-testid={`work-item-${item.itemId}-dismiss`}
          >
            Not useful
          </Button>
        </div>

        {/* Filing is offered, never required — a document-level remark has
            nowhere to go and must stay actionable anyway. */}
        {unplaced && ranked.length > 0 && (
          <div className="flex flex-col gap-1">
            <span className="text-[11px] uppercase tracking-wide text-text-tertiary">
              Best guesses
            </span>
            {ranked.map((c) => (
              <Button
                key={c.sectionId}
                size="sm"
                variant="secondary"
                onClick={() => onAttach(c.sectionId)}
                data-testid={`work-item-${item.itemId}-candidate`}
              >
                {c.sectionTitle ?? c.sectionId} — {c.reason}
              </Button>
            ))}
          </div>
        )}

        {unplaced && rest.length > 0 && (
          <label className="flex flex-col gap-1">
            <span className="text-[11px] uppercase tracking-wide text-text-tertiary">
              Or file it under
            </span>
            <Select
              size="sm"
              value=""
              placeholder="Choose a section…"
              options={rest.map((s) => ({ value: s.id, label: s.title || s.id }))}
              onChange={(e) => {
                if (e.target.value) onAttach(e.target.value);
              }}
              data-testid={`work-item-${item.itemId}-file-under`}
            />
          </label>
        )}
      </div>
    </Card>
  );
}

export default function WorkItemsPanel({ onClose, documentTitle, ...options }: WorkItemsPanelProps) {
  const { sections } = options;
  const {
    items,
    loading,
    error,
    propose,
    accept,
    reject,
    reattach,
    confirmAttachment,
  } = useWorkItems(options);

  // Split by whether there is something to decide on, NOT by where the item
  // sits. A drafted proposal for an unplaced remark is still a proposal, and
  // burying it in an "unplaced" tray would hide the decision it is asking for.
  const { proposed, pending } = useMemo(() => {
    const withProposal: WorkItem[] = [];
    const withoutProposal: WorkItem[] = [];
    for (const item of items) {
      if (item.proposal) withProposal.push(item);
      else withoutProposal.push(item);
    }
    return { proposed: withProposal, pending: withoutProposal };
  }, [items]);

  return (
    <div className="flex flex-col gap-4 p-3" data-testid="work-items-panel">
      {error && (
        <div
          className="rounded border border-danger-border bg-danger-bg px-2 py-1.5 text-xs text-danger-fg"
          data-testid="work-items-error"
        >
          {error}
        </div>
      )}

      {loading && <div className="text-xs text-text-tertiary">Loading…</div>}

      {/* The DOCUMENT and the change count lead the panel — not the name of the
          system that produced the queue. A reviewer arriving here should not
          have to read a diff to learn what is about to change. */}
      <ChangeReviewList
        documentTitle={documentTitle ?? 'This document'}
        changeCount={proposed.length}
        documentMeta={
          pending.length > 0
            ? `${pending.length} remark${pending.length === 1 ? '' : 's'} not yet drafted`
            : undefined
        }
        headerActions={
          onClose && (
            <Button size="sm" variant="ghost" onClick={onClose} data-testid="work-items-close">
              Close
            </Button>
          )
        }
        emptyState={
          pending.length > 0
            ? <p className="text-xs text-text-tertiary">Nothing drafted yet — draft a remark below.</p>
            : undefined
        }
        data-testid="work-items-review"
      >
        {proposed.map((item) => {
          const proposal = item.proposal!;
          const extra = verdictOf(item);
          return (
            <ProposalCard
              key={item.itemId}
              data-testid={`proposal-${item.itemId}`}
              utterance={item.utterance ?? item.text}
              kind={proposal.kind === 'prose' ? 'prose' : 'field'}
              status={item.proposalStatus ?? 'ready'}
              confidence={item.confidenceTier ?? 'low'}
              {...(item.attachState ? { attachState: item.attachState } : {})}
              targetLabel={targetLabel(item, sections)}
              category={changeCategory(item, sections)}
              path={changePath(item, sections)}
              {...(extra.createdBy ? { author: { name: extra.createdBy } } : {})}
              {...(extra.verdict ? { verdict: extra.verdict } : {})}
              {...(extra.verdictStatus ? { verdictStatus: extra.verdictStatus } : {})}
              {...(extra.verdictError ? { verdictError: extra.verdictError } : {})}
              {...(proposalRevision(item) ? { revision: proposalRevision(item) } : {})}
              {...(item.capturedContext?.reason
                ? { targetReason: item.capturedContext.reason }
                : {})}
              {...(proposal.rationale ? { rationale: proposal.rationale } : {})}
              {...(item.proposalError ? { draftError: item.proposalError } : {})}
              {...(proposal.kind === 'field'
                ? {
                    before: toStr(proposal.change.from),
                    after: toStr(proposal.change.to),
                  }
                : {
                    edits: proposal.edits.map((e) => ({
                      before: e.anchorQuote,
                      after: e.replacement,
                    })),
                  })}
              onAccept={(): Promise<ProposalApplyOutcome> => accept(item.itemId)}
              onReject={(reason) => void reject(item.itemId, reason)}
              onRedraft={() => void propose(item.itemId)}
              {...(item.attachState === 'author_only'
                ? { onConfirmAttachment: () => void confirmAttachment(item.itemId) }
                : {})}
            />
          );
        })}
      </ChangeReviewList>

      <section className="flex flex-col gap-2" data-testid="work-items-pending">
        {pending.map((item) => (
          <PendingRemark
            key={item.itemId}
            item={item}
            sections={sections}
            onPropose={() => void propose(item.itemId)}
            onAttach={(sectionId) => void reattach(item.itemId, sectionId)}
            onDismiss={() => void reject(item.itemId, 'not useful')}
          />
        ))}
      </section>

      {items.length === 0 && !loading && (
        <EmptyState
          title="Nothing yet"
          body="Press Transcribe and say what you want changed. What you said shows up here as something you can act on."
          testId="work-items-empty"
        />
      )}
    </div>
  );
}
