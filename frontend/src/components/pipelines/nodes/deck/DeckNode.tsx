// frontend/src/components/pipelines/nodes/deck/DeckNode.tsx
//
// Canvas face for a `deck` node. 1 input (`in`), 2 outputs (`out`, `error`) —
// the standard server-step wiring, which is what platform-api's executor
// routes on.
//
// Composed the same way every other node face in this repo is (and was, before
// the canonical eight moved into ui-components): `BaseNode` for the card,
// `categoryFor`/`portCls` for the visual channel, the LOCAL
// `useLatestStepForNode` for live run state (retry comes from the library's
// `useRetryFromStepIfWired`, via NodeRuntimeBridge). See the
// deleted `llm/LLMNode.tsx` at 17d2c097^ for the reference shape.
//
// What the face says that `ServerStepNode` could not: how many slides the run
// actually produced. That number is the whole answer to "did the deck step
// work", and until now the canvas showed the bare kind string and the reader
// had to open the JSON to find out.

import { Handle, Position, type NodeProps, type Node } from '@xyflow/react';
import {
  BaseNode,
  categoryFor,
  portCls,
  useRetryFromStepIfWired,
  type NodeExecutionState,
} from '@connorhoehn/ui-components/pipelines';
import type { DeckNodeData, DeckStepOutput } from '../../../../types/pipeline';
import { useLatestStepForNode } from '../../context/PipelineRunsContext';
import { asDeckOutput } from '../../utils/agentLoopOutputs';

type DeckData = DeckNodeData & {
  _state?: NodeExecutionState;
  _hasBreakpoint?: boolean;
  _pausedAtBreakpoint?: boolean;
} & Record<string, unknown>;

type DeckFlowNode = Node<DeckData, 'deck'>;

/** Where the spec will come from, in the handler's own resolution order. */
function specSource(data: DeckData): string {
  if (data.spec != null) return 'Pinned spec';
  const from = (data.specFrom ?? '').trim();
  return from.length > 0 ? from : 'From context';
}

export default function DeckNode(props: NodeProps<DeckFlowNode>) {
  const { id, data, selected } = props;

  const liveStep = useLatestStepForNode(id);
  const liveState: NodeExecutionState | undefined =
    liveStep?.status === 'cancelled' ? 'failed' : (liveStep?.status as NodeExecutionState | undefined);
  const replayState = data._state && data._state !== 'idle' ? data._state : undefined;
  const state: NodeExecutionState = replayState ?? liveState ?? data._state ?? 'idle';

  // `useRetryFromStepIfWired` (2.353.0), NOT `useRetryFromStep`: the latter
  // hands back a no-op when nothing can actually retry, which defeats
  // BaseNode's `typeof onRetry === 'function'` guard — the failed node drew a
  // live-looking Retry pill whose click resolved into the void. This one
  // returns `undefined` there, so the control is simply not drawn. Reads the
  // gateway's own runs store through NodeRuntimeBridge's host seam.
  const retry = useRetryFromStepIfWired();
  const onRetry = state === 'failed' && retry ? () => retry(id) : undefined;

  const output: DeckStepOutput | null = asDeckOutput(liveStep?.output);
  // Only claim a slide count once the step has actually produced one. A count
  // shown while the step is running would be last run's answer wearing this
  // run's state.
  const rendered = output && state === 'completed'
    ? `${output.slideCount} slide${output.slideCount === 1 ? '' : 's'} · ${output.revisionId}`
    : null;

  const subtitle = data.title || 'Presentation';
  const ariaLabel = `Deck node, ${subtitle}, ${rendered ?? specSource(data)}, state: ${state}`;

  return (
    <BaseNode
      icon="🖼"
      subtitle={subtitle}
      state={state}
      category={categoryFor('action')}
      body={<span className="italic">{rendered ?? specSource(data)}</span>}
      selected={selected}
      onRetry={onRetry}
      ariaLabel={ariaLabel}
      hasBreakpoint={data._hasBreakpoint}
      pausedAtBreakpoint={data._pausedAtBreakpoint}
    >
      <Handle type="target" position={Position.Left} id="in" className={portCls('data')} />
      <Handle type="source" position={Position.Right} id="out" className={`top-[40%] ${portCls('data')}`} />
      <Handle type="source" position={Position.Right} id="error" className={`top-[60%] ${portCls('error')}`} />
    </BaseNode>
  );
}
