// frontend/src/components/pipelines/nodes/meeting/MeetingNode.tsx
//
// Canvas face for a `meeting:create` node. Standard server-step wiring:
// 1 input (`in`), 2 outputs (`out`, `error`).
//
// The face reports the attendee count once the step has run, because zero
// attendees is the common real answer here (no directory match) and it is
// exactly what a reader needs to see without opening the step. A face that
// said only "Meeting" would hide the one fact worth knowing.

import { Handle, Position, type NodeProps, type Node } from '@xyflow/react';
import {
  BaseNode,
  categoryFor,
  portCls,
  useRetryFromStepIfWired,
  type NodeExecutionState,
} from '@connorhoehn/ui-components/pipelines';
import type { MeetingNodeData, MeetingStepOutput } from '../../../../types/pipeline';
import { useLatestStepForNode } from '../../context/PipelineRunsContext';
import { asMeetingOutput } from '../../utils/agentLoopOutputs';

type MeetingData = MeetingNodeData & {
  _state?: NodeExecutionState;
  _hasBreakpoint?: boolean;
  _pausedAtBreakpoint?: boolean;
} & Record<string, unknown>;

type MeetingFlowNode = Node<MeetingData, 'meeting:create'>;

export default function MeetingNode(props: NodeProps<MeetingFlowNode>) {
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

  const output: MeetingStepOutput | null = asMeetingOutput(liveStep?.output);
  const made = output && state === 'completed'
    ? `${output.attendeeCount} attendee${output.attendeeCount === 1 ? '' : 's'} · ${output.timeSource}`
    : null;

  const configured = data.team ? `Team: ${data.team}` : 'Team read from the title';
  const subtitle = data.title || 'Meeting';
  const ariaLabel = `Meeting node, ${subtitle}, ${made ?? configured}, state: ${state}`;

  return (
    <BaseNode
      icon="📅"
      subtitle={subtitle}
      state={state}
      category={categoryFor('action')}
      body={<span className="italic">{made ?? configured}</span>}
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
