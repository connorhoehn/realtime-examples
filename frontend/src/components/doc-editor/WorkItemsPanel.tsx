// frontend/src/components/doc-editor/WorkItemsPanel.tsx
//
// The visible end of the loop: everything a spoken remark turned into, and the
// controls that make it land.
//
// Composition only. Every pixel comes from ui-components (ProposalCard,
// WorkItemInbox, Button, Chip, EmptyState); the decisions live in useWorkItems.
// That split is what keeps "accept mutates the document" testable — the panel
// cannot fake success, because it only ever renders the outcome the hook hands
// back.

import { useMemo } from 'react';
import { Button, Chip } from '@connorhoehn/ui-components';
import {
  ProposalCard,
  WorkItemInbox,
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
}

/** What the proposal targets, in words a reader can check against the page. */
function targetLabel(item: WorkItem, sections: Array<{ id: string; title: string }>): string {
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

export default function WorkItemsPanel({ onClose, ...options }: WorkItemsPanelProps) {
  const { sections } = options;
  const {
    items,
    inbox,
    loading,
    error,
    propose,
    accept,
    reject,
    reattach,
    confirmAttachment,
  } = useWorkItems(options);

  const placed = useMemo(
    () => items.filter((i) => i.sectionId !== INBOX_SECTION_ID && i.attachState !== 'inbox'),
    [items],
  );

  const inboxEntries = useMemo(
    () =>
      inbox.map((i) => ({
        itemId: i.itemId,
        utterance: i.utterance ?? i.text,
        ...(i.capturedContext?.reason ? { reason: i.capturedContext.reason } : {}),
        ...(i.capturedContext?.contextSplit ? { contextSplit: true } : {}),
        ...(i.candidates ? { candidates: i.candidates } : {}),
      })),
    [inbox],
  );

  return (
    <div className="flex flex-col gap-4 p-3" data-testid="work-items-panel">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-semibold text-text-primary">From what you said</h2>
          <Chip tone="neutral" size="sm" mono>{items.length}</Chip>
        </div>
        {onClose && (
          <Button size="sm" variant="ghost" onClick={onClose} data-testid="work-items-close">
            Close
          </Button>
        )}
      </div>

      {error && (
        <div
          className="rounded border border-danger-border bg-danger-bg px-2 py-1.5 text-xs text-danger-fg"
          data-testid="work-items-error"
        >
          {error}
        </div>
      )}

      {loading && <div className="text-xs text-text-tertiary">Loading…</div>}

      <section className="flex flex-col gap-2">
        {placed.map((item) => {
          const proposal = item.proposal;
          const kind = proposal?.kind === 'prose' ? 'prose' : 'field';
          return (
            <div key={item.itemId} className="flex flex-col gap-1.5">
              {!proposal && item.proposalStatus !== 'drafting' && (
                <div className="flex flex-col gap-2 rounded-lg border border-border bg-surface p-3">
                  <blockquote className="border-l-2 border-border pl-2 text-sm italic text-text-primary">
                    “{item.utterance ?? item.text}”
                  </blockquote>
                  <div className="text-xs text-text-tertiary">
                    {targetLabel(item, sections)}
                    {item.capturedContext?.reason ? ` — ${item.capturedContext.reason}` : ''}
                  </div>
                  {item.proposalError && (
                    <div className="rounded border border-warning-border bg-warning-bg px-2 py-1.5 text-xs text-warning-fg">
                      {item.proposalError}
                    </div>
                  )}
                  <div>
                    <Button
                      size="sm"
                      variant="primary"
                      onClick={() => void propose(item.itemId)}
                      data-testid={`work-item-${item.itemId}-propose`}
                    >
                      Draft a change
                    </Button>
                  </div>
                </div>
              )}

              {proposal && (
                <ProposalCard
                  data-testid={`proposal-${item.itemId}`}
                  utterance={item.utterance ?? item.text}
                  kind={kind}
                  status={item.proposalStatus ?? 'ready'}
                  confidence={item.confidenceTier ?? 'low'}
                  {...(item.attachState ? { attachState: item.attachState } : {})}
                  targetLabel={targetLabel(item, sections)}
                  {...(item.capturedContext?.reason
                    ? { targetReason: item.capturedContext.reason }
                    : {})}
                  {...(proposal.rationale ? { rationale: proposal.rationale } : {})}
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
              )}
            </div>
          );
        })}
      </section>

      <section className="flex flex-col gap-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-text-tertiary">
          Unplaced
        </h3>
        <WorkItemInbox
          entries={inboxEntries}
          sections={sections}
          onAttach={(itemId, sectionId) => void reattach(itemId, sectionId)}
          onDismiss={(itemId) => void reject(itemId, 'not useful')}
        />
      </section>
    </div>
  );
}
