// frontend/src/components/pipelines/nodes/agenda/AgendaNode.tsx
//
// Canvas face for an `agenda:write` node. Standard server-step wiring:
// 1 input (`in`), 2 outputs (`out`, `error`).
//
// The face distinguishes `written: 'document'` from `written: 'row-only'`,
// because a row-only agenda is a completed step that produced an empty page —
// the kind of success that looks fine on a canvas and is a real problem for
// the deck step downstream that cites it.

import { Handle, Position, type NodeProps, type Node } from '@xyflow/react';
import {
  BaseNode,
  categoryFor,
  portCls,
  useRetryFromStepIfWired,
  type NodeExecutionState,
} from '@connorhoehn/ui-components/pipelines';
import type { AgendaNodeData, AgendaStepOutput } from '../../../../types/pipeline';
import { useLatestStepForNode } from '../../context/PipelineRunsContext';
import { asAgendaOutput } from '../../utils/agentLoopOutputs';

type AgendaData = AgendaNodeData & {
  _state?: NodeExecutionState;
  _hasBreakpoint?: boolean;
  _pausedAtBreakpoint?: boolean;
} & Record<string, unknown>;

type AgendaFlowNode = Node<AgendaData, 'agenda:write'>;

function agendaSource(data: AgendaData): string {
  if (data.agenda != null) return 'Pinned agenda';
  const from = (data.agendaFrom ?? '').trim();
  return from.length > 0 ? from : 'From context';
}

export default function AgendaNode(props: NodeProps<AgendaFlowNode>) {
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

  const output: AgendaStepOutput | null = asAgendaOutput(liveStep?.output);
  const wrote = output && state === 'completed'
    ? `${output.itemCount} item${output.itemCount === 1 ? '' : 's'}${output.written === 'row-only' ? ' · body not written' : ''}`
    : null;

  const subtitle = data.title || 'Agenda';
  const ariaLabel = `Agenda node, ${subtitle}, ${wrote ?? agendaSource(data)}, state: ${state}`;

  return (
    <BaseNode
      icon="📋"
      subtitle={subtitle}
      state={state}
      category={categoryFor('action')}
      body={<span className="italic">{wrote ?? agendaSource(data)}</span>}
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
