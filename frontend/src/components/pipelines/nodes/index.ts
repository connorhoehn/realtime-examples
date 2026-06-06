// frontend/src/components/pipelines/nodes/index.ts
//
// Registry of React Flow node components for the pipeline editor canvas.
// Consumed by the editor via `<ReactFlow nodeTypes={nodeTypes} />`.

import TriggerNode from './trigger/TriggerNode';
import LLMNode from './llm/LLMNode';
import TransformNode from './transform/TransformNode';
import ConditionNode from './condition/ConditionNode';
import ActionNode from './action/ActionNode';
import ForkNode from './fork/ForkNode';
import JoinNode from './join/JoinNode';
import ApprovalNode from './approval/ApprovalNode';
import VisionNode from './vision/VisionNode';
import ScatterNode from './scatter/ScatterNode';
import CropNode from './crop/CropNode';

export {
  TriggerNode,
  LLMNode,
  TransformNode,
  ConditionNode,
  ActionNode,
  ForkNode,
  JoinNode,
  ApprovalNode,
  VisionNode,
  ScatterNode,
  CropNode,
};

export { default as BaseNode, type NodeExecutionState } from './BaseNode';

export const nodeTypes = {
  trigger:                  TriggerNode,
  llm:                      LLMNode,
  transform:                TransformNode,
  condition:                ConditionNode,
  action:                   ActionNode,
  fork:                     ForkNode,
  join:                     JoinNode,
  approval:                 ApprovalNode,
  'image:vision-analyze':   VisionNode,
  scatter:                  ScatterNode,
  'image:crop':             CropNode,
} as const;
