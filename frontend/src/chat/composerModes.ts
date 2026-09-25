// frontend/src/chat/composerModes.ts
//
// What the composer's mode switch is made of, as data.
//
// The composer itself is transport-free and the page is 4,000 lines, so the
// two decisions worth reading — which loops become the process line, and what
// the Send button's menu offers — live here where they can be read and tested
// without a page.

import type { ComposerHint, ComposerMode, ComposerProcess, ComposerSendOption } from '@connorhoehn/ui-components/social/rich-composer';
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
 * The modes a chat conversation (a DM or a channel) offers. Terminal is not
 * one of them: a shell line has no place in a conversation, and a running
 * loop's shell lives in its lab (`ChatLabShell`), where there is one.
 */
export const CHAT_COMPOSER_MODES: readonly ComposerMode[] = ['chat', 'agent'];

/** A saved mode the conversation no longer offers (an old "terminal") reads as Chat. */
export function chatComposerMode(mode: ComposerMode): ComposerMode {
  return CHAT_COMPOSER_MODES.includes(mode) ? mode : 'chat';
}

/**
 * The Send button's own menu. No "Run in the cloud shell" — the conversation
 * has no Terminal mode for it to switch to.
 */
export function composerSendOptionsFor(): ComposerSendOption[] {
  return [
    { id: 'send', label: 'Send' },
    { id: 'agent', label: 'Send as agent task' },
  ];
}

// ---------------------------------------------------------------------------
// The editors' composer (Documents: page and presentation)
// ---------------------------------------------------------------------------
//
// The chat and the two editors float the same composer, so the words on it —
// what Send says per mode, why Terminal is off, which keys switch — are one
// copy here rather than three that drift. The rule that decides Terminal is
// the chat's: a terminal line goes to a RUNNING loop, and with none attached
// there is nothing for it to reach (`sendShellCommand`, MessagesPage).


/** Send's label per mode in an editor. Agent runs something; Terminal runs a line. */
export const EDITOR_SUBMIT_LABELS: Readonly<Record<ComposerMode, string>> = {
  chat: 'Send',
  agent: 'Run agent',
  terminal: 'Run',
};

/** Why Terminal is off in an editor with no running loop attached. */
export const TERMINAL_UNAVAILABLE_REASON = 'Start an agent task first — Terminal sends lines to a running agent loop.';

/** Why Chat is off in an editor that has no conversation to post to. */
export const CHAT_UNAVAILABLE_REASON = 'This file has no conversation to post to — Agent (⌥2) works on it directly.';

export interface EditorModeAvailability {
  disabledModes: ComposerMode[];
  modeUnavailableReasons: Partial<Record<ComposerMode, string>>;
}

/**
 * Which modes an editor's composer can serve right now, and why not.
 *
 * Agent is always available (the editor's own agent path). Chat needs a
 * conversation; Terminal needs a running loop. A mode that is off says why
 * instead of accepting a line it would drop.
 */
export function editorModeAvailability(opts: { hasConversation: boolean; instructableRunId?: string | null }): EditorModeAvailability {
  const disabledModes: ComposerMode[] = [];
  const modeUnavailableReasons: Partial<Record<ComposerMode, string>> = {};
  if (!opts.hasConversation) {
    disabledModes.push('chat');
    modeUnavailableReasons.chat = CHAT_UNAVAILABLE_REASON;
  }
  if (!opts.instructableRunId) {
    disabledModes.push('terminal');
    modeUnavailableReasons.terminal = TERMINAL_UNAVAILABLE_REASON;
  }
  return { disabledModes, modeUnavailableReasons };
}

/**
 * The mode to fall back to when the current one becomes unavailable — a run
 * ended under a terminal prompt, a conversation went away. Agent never goes.
 */
export function editorModeFallback(mode: ComposerMode, availability: EditorModeAvailability): ComposerMode {
  if (!availability.disabledModes.includes(mode)) return mode;
  return availability.disabledModes.includes('chat') ? 'agent' : 'chat';
}

/** The keys row under an editor's composer, per mode. */
export function editorModeHints(): Partial<Record<ComposerMode, readonly ComposerHint[]>> {
  const switchKeys: ComposerHint = { key: '⌥1 ⌥2 ⌥3', label: 'switch mode' };
  return {
    chat: [{ key: '/run', label: 'agent' }, { key: '>', label: 'terminal' }, switchKeys],
    agent: [{ key: 'Enter', label: 'run' }, { key: '>', label: 'terminal' }, switchKeys],
    terminal: [{ key: 'Enter', label: 'send to the loop' }, switchKeys],
  };
}

/** What a terminal line sent to a loop came back as, in words a person can act on. */
export type LoopInstructionOutcome =
  | { ok: true; message: string }
  | { ok: false; busy: boolean; message: string };

/**
 * A line typed at an editor's terminal prompt, sent to the attached loop.
 * 409 is the loop saying it is mid-task — a real answer, kept as "busy", not
 * a failure.
 */
export async function sendLoopInstruction(
  apiBaseUrl: string,
  runId: string,
  text: string,
  idToken: string | null,
): Promise<LoopInstructionOutcome> {
  try {
    const res = await fetch(`${apiBaseUrl}/api/agent-loops/${encodeURIComponent(runId)}/instruct`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(idToken ? { authorization: `Bearer ${idToken}` } : {}) },
      body: JSON.stringify({ text }),
    });
    if (res.status === 409) return { ok: false, busy: true, message: 'The agent is mid-task — that will not reach it until the step ends.' };
    if (!res.ok) return { ok: false, busy: false, message: `The loop answered ${res.status}; the line was not sent.` };
    return { ok: true, message: 'Sent to the agent loop.' };
  } catch (err) {
    return { ok: false, busy: false, message: err instanceof Error && err.message ? err.message : 'That could not be sent to the loop.' };
  }
}
