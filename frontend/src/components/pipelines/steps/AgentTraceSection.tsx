// frontend/src/components/pipelines/steps/AgentTraceSection.tsx
//
// The run-detail rendering of an `agent` step: the final text, an honest
// header, and the tool-call waterfall.
//
// The waterfall is ui-components' `TraceTimeline` — the span renderer that
// already existed with 11 passing unit tests and zero consumers. This is
// its first real data. We adapt (agentTrace.ts), we do not fork.
//
// The header is deliberately blunt about two things the raw JSON hides:
//   - `toolless` — the agent ran with no tools at all, i.e. it was an
//     expensive completion. Saying "0 tools" in small grey text is not
//     enough; it gets its own amber badge.
//   - `stopReason` — 'max_turns' and 'timeout' mean the agent was CUT OFF
//     mid-task, and its final text is therefore partial. A run that hit a
//     ceiling must not read like a run that finished.
//
// LIVE MODE (`live` prop): while the agent step is still running, the
// caller feeds a partial output synthesized from streamed
// `pipeline.step.agent.tool` events (StepExecution.agentLive). In this
// mode the header says "running" instead of a stop reason, turn/model
// badges are shown only when known, and a 1s tick keeps in-flight bars
// growing toward `now` (agentTrace measures open calls against the
// injectable clock). When the step completes, the persisted output takes
// over and this component renders exactly as before.

import { useEffect, useState } from 'react';
import { TraceTimeline } from '@connorhoehn/ui-components/agents';
import { colors } from '../../../constants/styles';
import type { AgentStepOutput, AgentStopReason } from '../../../types/pipeline';
import { StepSection } from './StepSection';
import { proseBlockStyle } from './stepStyles';
import { traceFromAgentStepOutput } from './agentTrace';

export interface AgentTraceSectionProps {
  stepId: string;
  output: AgentStepOutput;
  /** ISO — the step's own start; bounds the trace when no tools ran. */
  startedAt?: string;
  /** ISO — the step's own end. */
  completedAt?: string;
  /**
   * True while the step is still executing and `output` is a live partial
   * (streamed tool events, no final text/stopReason yet).
   */
  live?: boolean;
}

/** Amber = bounded-breach, red = failure, green = clean finish. */
const STOP_REASON_STYLE: Record<AgentStopReason, { bg: string; fg: string; label: string }> = {
  complete:  { bg: '#dcfce7', fg: '#166534', label: 'complete' },
  max_turns: { bg: '#fef3c7', fg: '#92400e', label: 'cut off: max turns' },
  timeout:   { bg: '#fef3c7', fg: '#92400e', label: 'cut off: timeout' },
  error:     { bg: '#fee2e2', fg: '#991b1b', label: 'error' },
  cancelled: { bg: '#e2e8f0', fg: '#475569', label: 'cancelled' },
};

function badgeStyle(bg: string, fg: string) {
  return {
    background: bg,
    color: fg,
    fontSize: 11,
    fontWeight: 600,
    padding: '2px 8px',
    borderRadius: 999,
    whiteSpace: 'nowrap' as const,
  };
}

/** 1s re-render tick while `active` — keeps in-flight bars honest. */
function useClockTick(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);
  return now;
}

export function AgentTraceSection({
  stepId,
  output,
  startedAt,
  completedAt,
  live = false,
}: AgentTraceSectionProps) {
  const hasInFlight = (output.toolCalls ?? []).some((c) => !c.endedAt);
  const now = useClockTick(live || hasInFlight);
  const trace = traceFromAgentStepOutput(stepId, output, { startedAt, completedAt, now, live });
  const callCount = output.toolCalls?.length ?? 0;
  const failedCalls = (output.toolCalls ?? []).filter((c) => c.endedAt && !c.ok).length;
  const stop = STOP_REASON_STYLE[output.stopReason] ?? STOP_REASON_STYLE.error;

  return (
    <StepSection title="Agent">
      {/* Honest header — turns, tools, and how it stopped (or that it hasn't). */}
      <div
        data-testid="agent-summary"
        style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginBottom: 10 }}
      >
        {output.model && (
          <span style={badgeStyle('#e0e7ff', '#3730a3')}>{output.model}</span>
        )}
        {(!live || output.turns > 0) && (
          <span style={badgeStyle(colors.surfaceHover, colors.textSecondary)}>
            {output.turns} turn{output.turns === 1 ? '' : 's'}
          </span>
        )}
        {output.toolless && !live ? (
          <span data-testid="agent-toolless-badge" style={badgeStyle('#fef3c7', '#92400e')}>
            no tools — ran as a plain completion (toolless)
          </span>
        ) : (
          <span data-testid="agent-toolcall-count" style={badgeStyle(colors.surfaceHover, colors.textSecondary)}>
            {callCount} tool call{callCount === 1 ? '' : 's'}
          </span>
        )}
        {failedCalls > 0 && (
          <span data-testid="agent-failed-calls" style={badgeStyle('#fee2e2', '#991b1b')}>
            {failedCalls} failed
          </span>
        )}
        {live ? (
          <span data-testid="agent-live-badge" style={badgeStyle('#dbeafe', '#1d4ed8')}>
            running — trace streaming
          </span>
        ) : (
          <span data-testid="agent-stop-reason" style={badgeStyle(stop.bg, stop.fg)}>
            {stop.label}
          </span>
        )}
      </div>

      {/* Tool-call waterfall — ui-components TraceTimeline, real data. */}
      <div data-testid="agent-trace">
        {callCount === 0 ? (
          <div
            style={{
              padding: '10px 12px',
              border: `1px solid ${colors.border}`,
              borderRadius: 8,
              fontSize: 12,
              color: colors.textTertiaryStrong,
              background: colors.surfaceInset,
            }}
          >
            {live
              ? 'No tool calls yet — the agent is thinking.'
              : 'No tool calls — nothing to trace. The agent produced its answer from the prompt alone.'}
          </div>
        ) : (
          // `agent` and `tool` are the only kinds this adapter can emit, so
          // the legend is narrowed to those two — showing swatches for
          // Retrieval / Guardrail / LLM here would advertise data that can
          // never appear (ui-components 2.96.0 `legendKinds`).
          <TraceTimeline trace={trace} title="Tool calls" legendKinds={['agent', 'tool']} />
        )}
      </div>

      {/* Final text. Labelled as partial when the agent was cut off. */}
      {output.text && (
        <div style={{ marginTop: 12 }}>
          <div style={{ fontSize: 11, fontWeight: 600, color: colors.textSecondary, marginBottom: 4 }}>
            {output.stopReason === 'complete' ? 'Final response' : 'Partial response'}
          </div>
          <div data-testid="agent-text" style={proseBlockStyle}>
            {output.text}
          </div>
        </div>
      )}
    </StepSection>
  );
}
