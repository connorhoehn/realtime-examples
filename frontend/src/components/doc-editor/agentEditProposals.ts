// frontend/src/components/doc-editor/agentEditProposals.ts
//
// What the page's agent-edit run looks like as proposals for ui-components'
// `ProposedEditStrip`. Pure, so the mapping is testable without a socket or
// an editor.
//
// The document agent (`POST /api/documents/:id/agent-edit`) writes its edit
// into the page as SUGGESTIONS — tracked-change marks under a key that names
// the run (`agent:haiku~<runId>@<ms>`, or `~<runId>.<n>@…` per arm of a looped
// apply; see runSuggestionKey.ts). Those marks are the change set: the
// Suggestions tab lists them, the canvas draws them, and this maps each one
// (per section editor) to one proposal. There is no second copy of the
// edit — Apply and Discard resolve the marks through the suggestion
// registry's `acceptOne` / `rejectOne`, the Suggestions tab's own path.
//
//   run queued / running / awaiting approval  → one `streaming` proposal,
//                                               summary = the instruction
//   run completed, marks under the run's key  → one `ready` proposal per mark
//   run completed, marks not yet replicated   → still `streaming`
//   run failed / rejected / a no-op           → nothing (the task strip says why)

import type { ProposedEdit } from '@connorhoehn/ui-components/doc-editor';
import type { AgentRunStatus } from '../../hooks/useAgentRunStatus';
import type { DocumentSuggestion } from '../../editor/suggestions/SuggestionModeContext';
import { suggestionKeyRunId } from '../../editor/suggestions/runSuggestionKey';

/** A verdict this page reached on a proposal (the strip, or the Suggestions tab). */
export type ProposalVerdict = 'applied' | 'discarded';

/** The streaming proposal's id for a run. */
export const streamingProposalId = (runId: string) => `run:${runId}`;

/** A suggestion's proposal id — unique per section editor, like the Suggestions tab's row key. */
export const suggestionProposalId = (s: Pick<DocumentSuggestion, 'sectionId' | 'key'>) => `${s.sectionId}::${s.key}`;

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);

/** The suggestions a run wrote, in document order. */
export function runSuggestions(runId: string, suggestions: readonly DocumentSuggestion[]): DocumentSuggestion[] {
  return suggestions.filter((s) => suggestionKeyRunId(s.key) === runId);
}

/**
 * One suggestion as a proposal. An insertion inserts; anything that removes
 * text (a replace, a delete, a format change) replaces its range. The anchor is
 * the range the marks cover — where the edit already sits in the canvas.
 */
export function proposalFromSuggestion(s: DocumentSuggestion, summary: string | undefined): ProposedEdit {
  const inserted = s.insertedBlocks.length > 0 ? s.insertedBlocks.join('\n') : s.insertedText;
  // A pure deletion lands nothing; the preview says what goes, so Apply has
  // something to show (the strip keeps Apply off for an empty preview).
  const text = inserted || (s.deletedText ? `Removes “${clip(s.deletedText, 160)}”` : '');
  return {
    id: suggestionProposalId(s),
    kind: s.kind === 'insert' ? 'insert' : 'replace',
    anchor: { from: s.from, to: s.to },
    content: { text },
    ...(summary ? { summary } : {}),
    status: 'ready',
  };
}

/** What a completed run said about itself, else the instruction. */
export function runSummary(runStatus: AgentRunStatus | undefined, instruction: string): string {
  return runStatus?.detail?.trim() || runStatus?.stepLabel?.trim() || instruction;
}

export interface AgentEditProposalsInput {
  runId: string;
  instruction: string;
  runStatus: AgentRunStatus | undefined;
  /** Every suggestion in the document (useDocumentSuggestions). */
  suggestions: readonly DocumentSuggestion[];
  /** Verdicts reached on this run's proposals, by proposal id. */
  verdicts: Readonly<Record<string, ProposalVerdict>>;
  /** Proposals already applied, as they looked — their marks are gone from the document. */
  applied: readonly ProposedEdit[];
  /** The person cancelled the streaming proposal (there is no cancel route; it is only hidden). */
  streamingHidden?: boolean;
}

export function agentEditProposals({
  runId, instruction, runStatus, suggestions, verdicts, applied, streamingHidden = false,
}: AgentEditProposalsInput): ProposedEdit[] {
  const phase = runStatus?.phase;
  const inFlight = phase === undefined || phase === 'received' || phase === 'running' || phase === 'awaiting_approval';
  const streaming: ProposedEdit = { id: streamingProposalId(runId), kind: 'insert', anchor: 'cursor', content: {}, summary: instruction, status: 'streaming' };
  if (inFlight) return streamingHidden ? [] : [streaming];
  if (phase !== 'completed' || runStatus?.noop) return [];

  const summary = runSummary(runStatus, instruction);
  const live = runSuggestions(runId, suggestions);
  const ready = live
    .filter((s) => !verdicts[suggestionProposalId(s)])
    .map((s) => proposalFromSuggestion(s, summary));
  const done = applied.filter((p) => !live.some((s) => suggestionProposalId(s) === p.id));
  if (ready.length === 0 && done.length === 0) {
    // Completed with suggestions the document has not shown yet (the marks
    // replicate through Yjs, the completion comes over the pipeline channel):
    // keep drafting until they land, unless the page already decided on them.
    const expected = (runStatus?.suggestion?.applied ?? 0) > 0 && Object.keys(verdicts).length === 0;
    return expected && !streamingHidden ? [streaming] : [];
  }
  return [...done, ...ready];
}
