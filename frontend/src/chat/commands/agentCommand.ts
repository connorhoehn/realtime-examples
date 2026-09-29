// frontend/src/chat/commands/agentCommand.ts
//
// `/agent <instruction> [--model x] [<N>k]` — turn a line of chat into a
// planned pipeline that runs, continuously, in a cloud workspace on a context
// budget, and open its lab beside the chat (the `lab` side pane) while the
// conversation — and any call docked in it — stays where it is.
//
// WHY THE CLIENT PARSES AT ALL, when the server re-parses and wins.
//
// Two reasons, and neither is "to save the server work". The first is the
// composer: the menu row for `/agent` has to say what the trailing `200k` and
// the leading `/meeting` did, and it can only say that if it understood them
// before anything was sent. The second is the round trip — `extra` carries the
// parse so a future server that trusts a richer client (a picked model, a
// budget set from a control rather than typed) has somewhere to read it from.
//
// The server is still authoritative: `platform-api`'s `parseAgentLoopCommand`
// re-parses `argumentText` and consults `extra` ONLY where the text said
// nothing. So a disagreement between the two is resolved in the text's favour,
// which is the one source both sides can see. This module's grammar is a
// deliberate mirror of that one — if you change a rule here, change it there.

import type { ChatCommand } from '@connorhoehn/ui-components/social';
import type { AppChatCommandDeps } from './deps';
import { dispatchServerCommand } from './dispatch';

/** Mirrors platform-api `src/chat/agentLoopPlanner.ts`. */
export const DEFAULT_CONTEXT_BUDGET_TOKENS = 200_000;
export const MIN_CONTEXT_BUDGET_TOKENS = 20_000;
export const MAX_CONTEXT_BUDGET_TOKENS = 1_000_000;
export const DEFAULT_LOOP_MODEL = 'sonnet';
export const MAX_INSTRUCTION_CHARS = 4_000;
export const MAX_HINTS = 6;

export interface ParsedAgentCommand {
  instruction: string;
  /** Leading `/word` tokens, without their slash, lowercased. Advisory to the planner. */
  hints: string[];
  contextBudgetTokens: number;
  model: string;
}

function clampBudget(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_CONTEXT_BUDGET_TOKENS;
  return Math.min(MAX_CONTEXT_BUDGET_TOKENS, Math.max(MIN_CONTEXT_BUDGET_TOKENS, Math.round(value)));
}

/**
 * `/meeting /agenda create a meeting with the platform team … 200k`
 *   → hints `['meeting','agenda']`, budget 200_000, model 'sonnet',
 *     instruction 'create a meeting with the platform team …'
 *
 * Hints are LEADING `/word` tokens only: a slash inside the sentence
 * ("either/or", a URL) belongs to the instruction. Budget and model are
 * TRAILING tokens, taken off the end in either order because people type them
 * in either. Whatever is left is the instruction.
 */
export function parseAgentCommand(argumentText: string): ParsedAgentCommand {
  const tokens = String(argumentText ?? '').trim().split(/\s+/).filter(Boolean);

  const hints: string[] = [];
  while (tokens.length > 0 && /^\/[a-z][\w-]*$/i.test(tokens[0]!) && hints.length < MAX_HINTS) {
    hints.push(tokens.shift()!.slice(1).toLowerCase());
  }

  let budget: number | undefined;
  let model: string | undefined;
  for (;;) {
    const last = tokens[tokens.length - 1];
    if (last === undefined) break;
    const kTokens = /^(\d+)k$/i.exec(last);
    if (kTokens && budget === undefined) {
      budget = Number(kTokens[1]) * 1000;
      tokens.pop();
      continue;
    }
    const inlineModel = /^--model=(.+)$/i.exec(last);
    if (inlineModel && model === undefined) {
      model = inlineModel[1];
      tokens.pop();
      continue;
    }
    const before = tokens[tokens.length - 2];
    if (before !== undefined && /^--model$/i.test(before) && model === undefined) {
      model = last;
      tokens.pop();
      tokens.pop();
      continue;
    }
    break;
  }

  return {
    instruction: tokens.join(' ').slice(0, MAX_INSTRUCTION_CHARS),
    hints,
    contextBudgetTokens: clampBudget(budget ?? DEFAULT_CONTEXT_BUDGET_TOKENS),
    model: (model ?? DEFAULT_LOOP_MODEL).slice(0, 40),
  };
}

/** `200000 → '200k'`, for the hint the composer shows before anything is sent. */
export function budgetLabel(tokens: number): string {
  return tokens >= 1000 ? `${Math.round(tokens / 1000)}k` : String(tokens);
}

export function agentCommand(deps: Pick<AppChatCommandDeps, 'apiBaseUrl'>): ChatCommand {
  return {
    trigger: '/agent',
    label: 'Start an agent loop',
    hint: 'in a cloud computer · budgeted',
    description: 'What happens: the instruction is planned into steps, each step becomes an agent node in a generated pipeline, and they run one after another in a single cloud workspace until each meets its acceptance. Leading /words are step hints, a trailing `200k` sets the context budget, `--model` picks the model. Its card streams progress in the thread and its lab opens beside the chat.',
    async run(ctx) {
      const argumentText = ctx.argumentText.trim();
      const parsed = parseAgentCommand(argumentText);
      if (!parsed.instruction) throw new Error('Say what the agent should do: /agent <instruction> [--model sonnet] [200k]');
      return dispatchServerCommand(
        deps.apiBaseUrl,
        ctx,
        '/agent',
        {
          text: argumentText,
          argumentText,
          // The server re-parses `argumentText` and wins; this only fills
          // gaps the text left (see the module comment).
          extra: {
            contextBudgetTokens: parsed.contextBudgetTokens,
            model: parsed.model,
            hints: parsed.hints,
          },
        },
        `/agent ${argumentText}`,
      );
    },
  };
}

export default agentCommand;
