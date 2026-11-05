// frontend/src/components/social/ChatSidePipeline.tsx
//
// A pipeline's STRUCTURE beside a conversation.
//
// The chat could already open a pipeline RUN side by side (`?panel=run:…`) —
// what happened, step by step, once. It could not open the pipeline itself. So
// "have a look at document-agent-review" in a thread had no destination except
// leaving the conversation for the full editor, which is a canvas sized for a
// window and unreadable in a 420px pane.
//
// What goes in the pane is the summary the editor's idle rail already uses:
// how the pipeline starts, its steps in execution order, and what validation
// thinks of it. That view was built for exactly this width — it is a list, so
// it degrades to a narrow column instead of a graph you have to pan.
//
// Read-only on purpose. Editing belongs on the full page; this is for reading a
// pipeline while talking about it.

import { useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';

import type { PipelineDefinition, ValidationIssue } from '../../types/pipeline';
// The REMOTE loader, the same one the editor's context uses. `pipelineStorage`
// exports a synchronous `loadPipeline` of the same name that reads localStorage
// and returns null off-box — calling `.then` on that is a crash, not a miss.
import { loadPipeline } from '../pipelines/persistence/pipelineStorageRemote';
import { validatePipeline } from '../pipelines/validation/validatePipeline';
import PipelineOverview from '../pipelines/canvas/PipelineOverview';
import { Card, Inline, StatusDot } from '@connorhoehn/ui-components/shared';
import { colors } from '../../constants/styles';

/** Loading / missing / failed states — a small status card, not a bare div. */
function StateMessage({
  tone,
  testId,
  children,
}: {
  tone: 'loading' | 'missing' | 'failed';
  testId?: string;
  children: ReactNode;
}) {
  const dotColor =
    tone === 'failed' ? colors.state.failed : tone === 'missing' ? colors.state.awaiting : colors.textTertiary;
  return (
    <Card padding="sm" className="m-3" data-testid={testId}>
      <Inline gap="sm" align="start">
        <StatusDot color={dotColor} pulse={tone === 'loading'} />
        <span className="text-xs leading-[1.5] text-text-secondary">{children}</span>
      </Inline>
    </Card>
  );
}

export interface ChatSidePipelineProps {
  pipelineId: string;
  /** Lets the frame show the pipeline's real name once it is known. */
  onTitleChange?: (title: string | null) => void;
  /** Open the full editor, focused on a node when one was clicked. */
  onOpenNode?: (pipelineId: string, nodeId: string) => void;
}

type LoadState =
  | { status: 'loading' }
  | { status: 'missing' }
  | { status: 'failed'; message: string }
  | { status: 'ready'; definition: PipelineDefinition };

export default function ChatSidePipeline({
  pipelineId,
  onTitleChange,
  onOpenNode,
}: ChatSidePipelineProps) {
  const [state, setState] = useState<LoadState>({ status: 'loading' });

  useEffect(() => {
    let cancelled = false;
    setState({ status: 'loading' });
    // Started inside the chain rather than called bare, so a loader that
    // throws SYNCHRONOUSLY lands in the catch below like any other failure.
    // The first version of this called `.then` on the same-named synchronous
    // loader from `pipelineStorage` and took the whole conversation down with
    // it; a panel beside a live chat has to fail in its own pane.
    Promise.resolve()
      .then(() => loadPipeline(pipelineId))
      .then((definition) => {
        if (cancelled) return;
        if (!definition) {
          setState({ status: 'missing' });
          onTitleChange?.(null);
          return;
        }
        setState({ status: 'ready', definition });
        onTitleChange?.(definition.name);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setState({
          status: 'failed',
          message: err instanceof Error ? err.message : String(err),
        });
      });
    return () => {
      cancelled = true;
    };
  }, [pipelineId, onTitleChange]);

  const definition = state.status === 'ready' ? state.definition : null;

  // Same validation the editor runs, so the pane and the page agree about what
  // is wrong with a pipeline rather than each having their own opinion.
  const issues = useMemo<ValidationIssue[]>(() => {
    if (!definition) return [];
    const result = validatePipeline(definition);
    return [...result.errors, ...result.warnings];
  }, [definition]);

  if (state.status === 'loading') {
    return <StateMessage tone="loading">Loading pipeline…</StateMessage>;
  }
  if (state.status === 'missing') {
    return (
      <StateMessage tone="missing" testId="chat-pipeline-missing">
        No pipeline called “{pipelineId}”. It may have been deleted, or belong to
        someone else.
      </StateMessage>
    );
  }
  if (state.status === 'failed') {
    return (
      <StateMessage tone="failed" testId="chat-pipeline-error">
        Couldn’t load that pipeline — {state.message}.
      </StateMessage>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface" data-testid="chat-pipeline-panel">
      <PipelineOverview
        definition={state.definition}
        issues={issues}
        onSelectNode={(nodeId) => onOpenNode?.(pipelineId, nodeId)}
      />
    </div>
  );
}
