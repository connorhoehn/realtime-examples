// frontend/src/editor/proposals/applyProseProposal.ts
//
// Stage an AI proposal into a section's prose as SUGGESTION MARKS.
//
// The proposal is not a bespoke object that some custom accept button later
// interprets. It BECOMES marks in the document, which buys four things at once:
//
//   * accept and reject are ordinary ProseMirror steps, so the same review
//     chrome that handles a colleague's tracked change handles this;
//   * Yjs replicates the marks like any other content, so no new sync path;
//   * the stale-diff problem solves itself, because marks are CRDT-resident and
//     rebase with the text around them — a proposal against a paragraph someone
//     is editing follows the paragraph instead of pointing at a dead offset;
//   * the author identity is injectable, so the proposal is labelled as one.
//
// Google Docs and Gemini converged on the same shape. It is worth noting why the
// obvious alternative is wrong: storing `{from, to, replacement}` and applying it
// on accept means storing positions that go stale the instant anyone types, and
// then either applying them anyway (corrupting the document) or refusing
// (making the feature useless in a live document, which is the only kind we
// have).
//
// WHAT THIS FILE CANNOT DO
//
// It cannot run without a mounted editor for the target section. There is no
// server-side Y.Doc anywhere in this system — the gateway relays CRDT bytes
// opaquely — so an AI cannot author into a document except through a live
// browser. `editorFor` returning null is therefore a first-class outcome and is
// reported, not swallowed.

import type { Editor } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { authorSuggestionsAs, proposalAuthor } from '../suggestions/SuggestChanges';
import { suggestionKey, createSuggestionIdentity } from '../../vendor/prosemirror-suggest-changes';

export interface ProseEdit {
  /** Verbatim text to replace. Empty means append at the end of the section. */
  anchorQuote: string;
  /** Replacement text. Empty means delete the quoted text. */
  replacement: string;
}

export interface ProseProposal {
  kind: 'prose';
  proposalId: string;
  sectionId: string;
  edits: ProseEdit[];
  rationale?: string;
}

export type ProseStageResult =
  | {
      ok: true;
      editsApplied: number;
      /** Identity key of the marks, so the receipt can name what was staged. */
      suggestionKey: string;
    }
  | { ok: false; reason: 'no-editor'; sectionId: string }
  | { ok: false; reason: 'not-found'; missing: string }
  | { ok: false; reason: 'ambiguous'; quote: string; occurrences: number };

/**
 * Flatten a document to plain text plus a per-character position index.
 *
 * THE SNAPSHOT SENT TO THE MODEL MUST COME FROM THIS SAME FUNCTION. The model
 * is told to quote verbatim from the text it is shown, and the quote is later
 * resolved against the live editor. If those two flattenings differ by so much
 * as a newline, a quote can be present in one and absent from the other — and
 * the failure surfaces much later, as an accept that mysteriously finds nothing.
 * One function, both callers.
 *
 * Blocks are joined with a newline rather than concatenated, so the model is not
 * asked to read "end of one paragraphstart of the next" and does not learn to
 * quote across a seam that is not really there.
 */
export function flattenDoc(doc: PMNode): { text: string; offsets: number[] } {
  let text = '';
  const offsets: number[] = [];

  doc.forEach((block, blockOffset) => {
    if (text.length > 0) {
      // The separator is mapped to the boundary position between the two
      // blocks, so a range that happens to end on it still clamps sanely.
      text += '\n';
      offsets.push(blockOffset);
    }
    block.descendants((node, pos) => {
      if (node.isText && node.text) {
        // `pos` is relative to the block's content, which starts one token in.
        const base = blockOffset + 1 + pos;
        for (let i = 0; i < node.text.length; i += 1) offsets.push(base + i);
        text += node.text;
      }
      return true;
    });
  });

  return { text, offsets };
}

/** Plain text of a live editor, flattened exactly as the model will see it. */
export function editorPlainText(editor: Editor): string {
  return flattenDoc(editor.state.doc).text;
}

/**
 * Find `quote` in the editor's text, returning ProseMirror document positions.
 *
 * Walks the document rather than the rendered DOM, because the DOM carries
 * decorations and the zero-width anchors the suggestion marks use, none of which
 * are part of the document. Returns EVERY occurrence: a quote that matches twice
 * does not identify a range, and guessing which one the model meant is exactly
 * the kind of silent mis-attachment this feature must not have.
 */
export function findQuoteRanges(
  editor: Editor,
  quote: string,
): Array<{ from: number; to: number }> {
  if (!quote) return [];
  const { text: flat, offsets } = flattenDoc(editor.state.doc);

  const ranges: Array<{ from: number; to: number }> = [];
  let index = flat.indexOf(quote);
  while (index !== -1) {
    const from = offsets[index];
    const lastCharPos = offsets[index + quote.length - 1];
    if (from !== undefined && lastCharPos !== undefined) {
      ranges.push({ from, to: lastCharPos + 1 });
    }
    index = flat.indexOf(quote, index + 1);
  }
  return ranges;
}

/**
 * Stage the proposal. Nothing is committed to the prose — every edit lands as a
 * suggestion awaiting a human, which is the entire point.
 *
 * Edits are applied back-to-front. A forward pass would invalidate every
 * position after the first edit, and re-resolving between edits would then have
 * to search text this function had itself just changed.
 */
export function stageProseProposal(
  editor: Editor | null,
  proposal: ProseProposal,
  label = 'AI proposal',
): ProseStageResult {
  if (!editor || editor.isDestroyed) {
    return { ok: false, reason: 'no-editor', sectionId: proposal.sectionId };
  }

  // Resolve every edit BEFORE changing anything. A proposal that is only half
  // applicable must not half-apply: the reviewer would see a partial change with
  // no indication that the rest was dropped.
  const resolved: Array<{ from: number; to: number; replacement: string }> = [];
  for (const edit of proposal.edits) {
    if (!edit.anchorQuote) {
      const end = editor.state.doc.content.size;
      resolved.push({ from: end, to: end, replacement: edit.replacement });
      continue;
    }
    const ranges = findQuoteRanges(editor, edit.anchorQuote);
    if (ranges.length === 0) {
      return { ok: false, reason: 'not-found', missing: edit.anchorQuote };
    }
    if (ranges.length > 1) {
      return {
        ok: false,
        reason: 'ambiguous',
        quote: edit.anchorQuote,
        occurrences: ranges.length,
      };
    }
    resolved.push({ ...ranges[0]!, replacement: edit.replacement });
  }

  resolved.sort((a, b) => b.from - a.from);

  const author = proposalAuthor(proposal.proposalId, label);
  authorSuggestionsAs(editor, author, () => {
    for (const edit of resolved) {
      const chain = editor.chain();
      if (edit.replacement) {
        chain.insertContentAt({ from: edit.from, to: edit.to }, edit.replacement);
      } else {
        chain.deleteRange({ from: edit.from, to: edit.to });
      }
      chain.run();
    }
  });

  return {
    ok: true,
    editsApplied: resolved.length,
    // The date bucket is irrelevant to uniqueness here — the author id already
    // carries the proposal id — but the key must be computed the same way the
    // review chrome computes it, or accept-by-key would miss.
    suggestionKey: suggestionKey(createSuggestionIdentity(author.id, author.name)),
  };
}

/** Human-readable explanation for the card that has to show the refusal. */
export function describeProseStageFailure(result: ProseStageResult): string {
  if (result.ok) return '';
  if (result.reason === 'no-editor') {
    return `Section "${result.sectionId}" is not open. Scroll to it or expand it, then try again.`;
  }
  if (result.reason === 'not-found') {
    return `The text this was drafted against is no longer in the section: ${JSON.stringify(
      result.missing.slice(0, 80),
    )}. Re-draft the proposal.`;
  }
  return `${JSON.stringify(result.quote.slice(0, 80))} appears ${result.occurrences} times, so it does not identify one place to edit. Re-draft the proposal.`;
}
