// frontend/src/chat/commands/workflowCommand.ts
//
// `/workflow <pipeline>` — choose the pipeline a document's run draft uses.
//
// A composer command, not a chat command: it never runs anything. Its argument
// menu lists the Pipelines catalog (the real definitions `usePipelineCatalog`
// read), the pick rides on the draft as `command.argument`, and the docked
// composer turns Send into "Prepare run", which saves a run draft for the open
// document (`useRunDraft.save`). Dispatch is the Run draft pane's button.
//
// Pure, so the list and the parse can be tested without a socket.

import { createElement } from 'react';
import { BranchIcon } from '@connorhoehn/ui-components/shared';
import type { ComposerArgumentItem, ComposerCommand } from '@connorhoehn/ui-components/social/rich-composer';
import type { PipelineDefinitionSummary } from '@connorhoehn/realtime-modules/client';

export const WORKFLOW_TRIGGER = '/workflow';

/** The catalog fields the picker reads. */
export type WorkflowCatalogEntry = Pick<PipelineDefinitionSummary, 'id' | 'name' | 'kind' | 'workType' | 'status' | 'mark'>
  & Partial<Pick<PipelineDefinitionSummary, 'description'>>;

/** A pipeline the draft can use. `id` is the pipeline id; `label` is what the chip and the draft show. */
export interface WorkflowChoice extends ComposerArgumentItem {
  pipelineId: string;
}

/**
 * The pipelines that can run for a document: the catalog's document, agent and
 * other work — never conversation work (it reads a transcript) and never archived. The label is the pipeline id (the mockup's
 * "/workflow presentation-deck"), since that is what a person types; the name
 * is the hint. Ordered: the pipelines for this file kind first, then agents,
 * the other document pipelines, then the rest, each by name.
 */
export function workflowChoices(
  entries: readonly WorkflowCatalogEntry[],
  fileKind: 'page' | 'presentation' | 'diagram' | string = 'page',
): WorkflowChoice[] {
  const ownKind = fileKind === 'page' ? 'document' : fileKind;
  const rank = (e: WorkflowCatalogEntry) => (e.kind === ownKind ? 0 : e.workType === 'agents' ? 1 : e.workType === 'documents' ? 2 : 3);
  return entries
    // Conversation work (calls, recordings) reads a transcript, not a page.
    .filter((e) => e.status !== 'archived' && e.workType !== 'conversations')
    .slice()
    .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
    .map((e) => ({
      id: e.id,
      pipelineId: e.id,
      label: e.id,
      // No per-row glyph: the catalog's `mark` can be a word ("workflow"), and
      // the chip already carries the command's branch mark.
      hint: e.status === 'draft' ? `${e.name} · draft` : e.name,
    }));
}

/** Filters choices by what was typed after `/workflow` (id or name, case-insensitive). */
export function searchWorkflowChoices(choices: readonly WorkflowChoice[], query: string): WorkflowChoice[] {
  const q = query.trim().toLowerCase();
  if (!q) return choices.slice(0, 12);
  return choices.filter((c) => c.label.toLowerCase().includes(q) || (c.hint ?? '').toLowerCase().includes(q)).slice(0, 12);
}

/**
 * The composer command. `choices` is read at search time through a getter so
 * the command object can stay stable while the catalog loads.
 */
export function workflowCommand(getChoices: () => readonly WorkflowChoice[], opts: { loading?: boolean } = {}): ComposerCommand {
  return {
    trigger: WORKFLOW_TRIGGER,
    label: 'Prepare a run of a pipeline on this document',
    hint: 'Saves a run draft — nothing runs until you dispatch it',
    description: 'Pick a pipeline from the list, then say what it should do. Prepare run saves a draft beside the document; the Run draft pane shows its estimate and dispatches it when you choose.',
    icon: createElement(BranchIcon, { size: 12 }),
    argument: {
      placeholder: opts.loading ? 'loading pipelines…' : 'pick a pipeline',
      search: (query) => searchWorkflowChoices(getChoices(), query),
      onPick: () => 'insert',
    },
  };
}

/**
 * What a sent draft asks for. The pipeline is the picked argument when the
 * composer kept it (its label still in the text), else the first word after
 * `/workflow` matched against the choices by id. The instruction is the rest,
 * with the Agent mode's `/agent ` prefix removed.
 */
export function parseWorkflowDraft(
  text: string,
  choices: readonly WorkflowChoice[],
  picked?: ComposerArgumentItem | null,
): { pipelineId: string | null; instruction: string; named: string | null } | null {
  let rest = text.trimStart().replace(/^\/agent\b\s*/i, '');
  if (!rest.toLowerCase().startsWith(WORKFLOW_TRIGGER)) return null;
  rest = rest.slice(WORKFLOW_TRIGGER.length);
  if (rest && !/^\s/.test(rest)) return null; // `/workflows` is not the command
  rest = rest.replace(/^[ \t]+/, '');
  if (picked && rest.startsWith(picked.label)) {
    return { pipelineId: picked.id, instruction: rest.slice(picked.label.length).trim(), named: picked.label };
  }
  const word = /^(\S+)/.exec(rest)?.[1] ?? null;
  if (!word) return { pipelineId: null, instruction: '', named: null };
  const hit = choices.find((c) => c.label.toLowerCase() === word.toLowerCase());
  return { pipelineId: hit?.pipelineId ?? null, instruction: rest.slice(word.length).trim(), named: word };
}

/** Escapes text for the composer's HTML draft. */
function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * The draft HTML after choosing a pipeline from "Workflow ▾": the command on
 * its own first line, then whatever was already written. A draft that already
 * names a workflow has that first line replaced.
 */
export function withWorkflowLine(html: string, choice: Pick<WorkflowChoice, 'label'>): string {
  const line = `<p>${WORKFLOW_TRIGGER} ${escapeHtml(choice.label)}</p>`;
  const body = (html || '').replace(/^<p>\s*\/workflow\b[^<]*<\/p>/i, '');
  const empty = !body || /^<p><\/p>$/.test(body);
  // The command keeps a line of its own, with the instruction on the next
  // one — the composer then hides the whole line behind the chip and puts
  // the caret on the instruction line (an inline command with no text after
  // it would leave the caret at the end of the hidden label).
  return empty ? `${line}<p></p>` : line + body;
}
