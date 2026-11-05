// frontend/src/components/pipelines/LiveOutputPanel.tsx
//
// Live Token Streaming panel — shows LLM output as it arrives during pipeline
// execution. Subscribes to the EventStream wildcard channel and filters for
// pipeline.llm.* events matching the active runId.
//
// Features:
//  - Streams tokens in real time
//  - Groups output by stepId in collapsible sections
//  - Shows a summary line when a step's stream completes
//  - Auto-scrolls to bottom (detaches on manual scroll up)
//  - Permanently-dark terminal chrome, independent of the app's light/dark
//    theme — the same idea as LogStream's tone="code" default and
//    ContextInspector's bg-code-*/text-code-* panel just above this one in
//    the editor's right rail.
//
// Migrated off inline styles onto ui-components composites + the `code-*`
// Tailwind token classes (bg-code-surface, text-code-text, etc. — the same
// permanently-dark palette ContextInspector.tsx and PipelineEditorPage.tsx
// already use for terminal-styled chrome elsewhere in this editor).
//
// Two primitives that would otherwise fit were left out, deliberately:
//   - InlinePanel: its `variant="dark"` chrome is undocumented as to whether
//     it's a fixed palette or just "darker in the current theme" — the wrong
//     answer here means white-on-white in light mode. The code-* tokens are
//     explicitly documented as permanently dark, so the panel chrome is a
//     plain div carrying them instead.
//   - LogStream: its `lines` are a flat, ungrouped list, and this panel's
//     defining feature is per-step collapsible sections around a
//     live-growing block of text — LogStream has no slot for that. The
//     scroll region stays a plain div with the same pin-to-bottom logic it
//     always had; each step's accumulated text renders through CodeBlock
//     (theme="dark", an explicit override, not theme-inherited).
// StatusDot and Chip (palette="code") are both documented as permanently
// dark regardless of host theme, so the "streaming" indicators use those.
// The custom @keyframes blink previously injected into <head> is gone —
// StatusDot's own `pulse` is the only animation now.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Chip, CodeBlock, StatusDot } from '@connorhoehn/ui-components/shared';
import type { PipelineEventMap } from '../../types/pipeline';
import { useEventStream } from './context/EventStreamContext';
import type { WildcardEvent } from './context/EventStreamContext';

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

export interface LiveOutputPanelProps {
  runId: string | null;
  visible: boolean;
}

// ---------------------------------------------------------------------------
// Internal types
// ---------------------------------------------------------------------------

interface StepStream {
  stepId: string;
  tokens: string[];
  /** Accumulated text (avoids joining on every render). */
  text: string;
  /** Whether the stream is still open (tokens arriving). */
  active: boolean;
  /** Summary shown after pipeline.llm.response arrives. */
  summary: string | null;
  /** Whether the section is collapsed by the user. */
  collapsed: boolean;
  /** Timestamp of first token or stream open. */
  startedAt: number;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export default function LiveOutputPanel({ runId, visible }: LiveOutputPanelProps) {
  const [steps, setSteps] = useState<Map<string, StepStream>>(new Map());
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const pinnedRef = useRef(true);
  const prevRunIdRef = useRef<string | null>(null);

  // Reset state when runId changes.
  useEffect(() => {
    if (runId !== prevRunIdRef.current) {
      prevRunIdRef.current = runId;
      setSteps(new Map());
      pinnedRef.current = true;
    }
  }, [runId]);

  // Scroll pinning logic.
  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 30;
    pinnedRef.current = atBottom;
  }, []);

  // Auto-scroll when content changes.
  const autoScroll = useCallback(() => {
    if (!pinnedRef.current) return;
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, []);

  // Subscribe to wildcard event stream and filter for LLM events.
  const handler = useCallback(
    (envelope: PipelineEventMap[keyof PipelineEventMap] | WildcardEvent) => {
      if (!('eventType' in envelope)) return;
      const { eventType, payload } = envelope as { eventType: string; payload: Record<string, unknown> };

      // Only handle LLM streaming events.
      if (!eventType.startsWith('pipeline.llm.')) return;

      const eventRunId = payload?.runId as string | undefined;
      // Filter by active runId (use ref to avoid stale closure).
      if (!runId || eventRunId !== runId) return;

      const stepId = payload?.stepId as string | undefined;
      if (!stepId) return;

      if (eventType === 'pipeline.llm.stream.opened') {
        setSteps((prev) => {
          const next = new Map(prev);
          if (!next.has(stepId)) {
            next.set(stepId, {
              stepId,
              tokens: [],
              text: '',
              active: true,
              summary: null,
              collapsed: false,
              startedAt: Date.now(),
            });
          }
          return next;
        });
      } else if (eventType === 'pipeline.llm.token') {
        const token = payload?.token as string | undefined;
        if (token === undefined) return;
        setSteps((prev) => {
          const next = new Map(prev);
          const existing = next.get(stepId);
          if (existing) {
            const updated = {
              ...existing,
              tokens: [...existing.tokens, token],
              text: existing.text + token,
              active: true,
            };
            next.set(stepId, updated);
          } else {
            // Stream opened event might have been missed; create entry.
            next.set(stepId, {
              stepId,
              tokens: [token],
              text: token,
              active: true,
              summary: null,
              collapsed: false,
              startedAt: Date.now(),
            });
          }
          return next;
        });
      } else if (eventType === 'pipeline.llm.response') {
        const tokensIn = payload?.tokensIn as number | undefined;
        const tokensOut = payload?.tokensOut as number | undefined;
        setSteps((prev) => {
          const next = new Map(prev);
          const existing = next.get(stepId);
          const durationMs = existing
            ? Date.now() - existing.startedAt
            : 0;
          const durationLabel = durationMs > 1000
            ? `${(durationMs / 1000).toFixed(1)}s`
            : `${durationMs}ms`;
          const summary = `${stepId}: ${tokensIn ?? '?'} tokens in, ${tokensOut ?? '?'} tokens out (${durationLabel})`;
          if (existing) {
            next.set(stepId, {
              ...existing,
              active: false,
              summary,
            });
          } else {
            next.set(stepId, {
              stepId,
              tokens: [],
              text: '',
              active: false,
              summary,
              collapsed: false,
              startedAt: Date.now(),
            });
          }
          return next;
        });
      }
    },
    [runId],
  );

  useEventStream<keyof PipelineEventMap>('*', handler);

  // Auto-scroll after state updates.
  useEffect(() => {
    autoScroll();
  }, [steps, autoScroll]);

  // Toggle collapse for a step section.
  const toggleCollapse = useCallback((stepId: string) => {
    setSteps((prev) => {
      const next = new Map(prev);
      const existing = next.get(stepId);
      if (existing) {
        next.set(stepId, { ...existing, collapsed: !existing.collapsed });
      }
      return next;
    });
  }, []);

  // Determine if any step is actively streaming.
  const hasActiveStream = useMemo(() => {
    for (const s of steps.values()) {
      if (s.active) return true;
    }
    return false;
  }, [steps]);

  const stepEntries = useMemo(() => Array.from(steps.values()), [steps]);

  if (!visible) return null;

  return (
    <div
      data-testid="live-output-panel"
      className="flex max-h-[320px] min-h-[160px] flex-col overflow-hidden border-t border-code-border bg-code-surface"
    >
      {/* Header */}
      <div className="flex shrink-0 items-center justify-between border-b border-code-border bg-code-panel px-3.5 py-2">
        <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-code-text">
          <span>Live Output</span>
          {hasActiveStream && (
            <StatusDot color="var(--color-code-green)" pulse size="xs" label="Streaming" />
          )}
          {runId && (
            <span className="text-[10px] font-normal normal-case text-code-muted">
              {runId.slice(0, 8)}...
            </span>
          )}
        </div>
      </div>

      {/* Body */}
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="flex-1 overflow-y-auto px-3.5 py-2.5 font-mono text-[13px] leading-relaxed text-code-text"
      >
        {stepEntries.length === 0 ? (
          <div className="flex h-full items-center justify-center text-sm italic text-code-muted">
            {runId
              ? 'Waiting for LLM output...'
              : 'No active run'}
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {stepEntries.map((step) => (
              <div key={step.stepId}>
                {/* Section header */}
                <Button
                  type="button"
                  variant="ghost"
                  tone="code"
                  fullWidth
                  onClick={() => toggleCollapse(step.stepId)}
                  data-testid={`live-output-step-toggle-${step.stepId}`}
                  className="mb-1.5 justify-start gap-2 border-b border-code-border pb-1.5 text-left text-[11px] font-semibold text-code-muted"
                >
                  <span className="text-[10px]">
                    {step.collapsed ? '▶' : '▼'}
                  </span>
                  <span className={step.active ? 'text-code-blue' : undefined}>{step.stepId}</span>
                  {step.active && (
                    <StatusDot color="var(--color-code-green)" pulse size="xs" label="streaming" />
                  )}
                </Button>

                {/* Token content */}
                {!step.collapsed && (
                  <>
                    {step.text.length > 0 && (
                      <CodeBlock
                        code={step.text}
                        language="text"
                        theme="console"
                        copyButton={false}
                        data-testid={`live-output-step-text-${step.stepId}`}
                      />
                    )}
                    {step.summary && (
                      <Chip tone="success" palette="code" className="mt-2">
                        ✓ {step.summary}
                      </Chip>
                    )}
                  </>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
