// frontend/src/chat/composerModes.ts
//
// What the composer's mode switch is made of, as data.
//
// The composer itself is transport-free and the page is 4,000 lines, so the
// two decisions worth reading — which loops become the process line, and what
// the Send button's menu offers — live here where they can be read and tested
// without a page.

import type { ComposerProcess, ComposerSendOption } from '@connorhoehn/ui-components/social/rich-composer';
import { computeStatusOfLoop, type AgentLoopSummary } from '../work-graph/agentLoopFleet';

/** How many processes the one-line strip shows before it stops being one line. */
export const MAX_COMPOSER_PROCESSES = 3;

/**
 * The loops this conversation started, as the strip above the editor.
 *
 * Labelled by the INSTRUCTION, which is what the person typed and will
 * recognise — not the box name, which they never chose and which reads as an
 * unrelated machine when it appears beside their own words.
 */
export function composerProcessesOf(loops: readonly AgentLoopSummary[]): ComposerProcess[] {
  return loops.slice(0, MAX_COMPOSER_PROCESSES).map((loop) => {
    const status = computeStatusOfLoop(loop.status);
    return {
      id: loop.runId,
      label: loop.title,
      tone: status === 'running' ? 'running' as const
        : status === 'error' ? 'failed' as const
          : status === 'idle' ? 'done' as const
            : 'idle' as const,
    };
  });
}

/** The newest loop still working — the one a terminal line is addressed to. */
export function instructableLoop(loops: readonly AgentLoopSummary[]): AgentLoopSummary | undefined {
  return loops.find((loop) => computeStatusOfLoop(loop.status) === 'running');
}

/**
 * Whether ANY of this conversation's loops is mid-flight — planning, starting,
 * queued or running.
 *
 * Deliberately not `instructableLoop(...) !== undefined`, even though the two
 * agree today. That one answers "where does a terminal line go", which is a
 * question about the newest loop; this one answers "is this conversation
 * working", which is what the column's backdrop leans on, and a second loop
 * still planning behind a finished one is still work in progress.
 */
export function conversationIsWorking(loops: readonly AgentLoopSummary[]): boolean {
  return loops.some((loop) => computeStatusOfLoop(loop.status) === 'running');
}

/**
 * The Send button's own menu.
 *
 * "Run in the cloud shell" is offered only where there IS a shell to run in —
 * a menu row that reports "there is no running loop" after you press it is a
 * row that should not have been there.
 */
export function composerSendOptionsFor(hasRunningLoop: boolean): ComposerSendOption[] {
  return [
    { id: 'send', label: 'Send' },
    { id: 'agent', label: 'Send as agent task' },
    ...(hasRunningLoop ? [{ id: 'shell', label: 'Run in the cloud shell' }] : []),
  ];
}
