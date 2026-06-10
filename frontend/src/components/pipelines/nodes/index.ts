// frontend/src/components/pipelines/nodes/index.ts
//
// Registry of React Flow node components for the pipeline editor canvas.
// Consumed by the editor via `<ReactFlow nodeTypes={nodeTypes} />`.
//
// Phase 2b+2c migration: all image/vision/transform/generative nodes are now
// re-imported from @connorhoehn/ui-components. Local copies are deprecated —
// see the DEPRECATED comment at the top of each local file.

import TriggerNode from './trigger/TriggerNode';
import LLMNode from './llm/LLMNode';
import TransformNode from './transform/TransformNode';
import ConditionNode from './condition/ConditionNode';
import ActionNode from './action/ActionNode';
import ForkNode from './fork/ForkNode';
import JoinNode from './join/JoinNode';
import ApprovalNode from './approval/ApprovalNode';

// Phase 1 migration — image-source, image:save, scatter re-imported from ui-components.
// Phase 2b+2c migration — all remaining image pipeline nodes re-imported from ui-components.
// Node-visuals (2026-06-10, ui-components v2.33.0): BaseNode + categoryFor +
// portCls now come from ui-components. The 8 canonical node components
// (trigger/llm/transform/condition/action/fork/join/approval) stay LOCAL on
// purpose: they read live execution state from the gateway's own
// PipelineRunsContext (./context/PipelineRunsContext). The ui-components
// copies subscribe to ui-components' bundled PipelineRunsContext, which has
// no provider mounted in this app — importing them would freeze node faces
// at 'idle' during live runs. They consume the shared visual system
// (BaseNode category prop + portCls handles) instead.
import {
  ImageSourceNode,
  SaveNode,
  ScatterNode,
  ResizeNode,
  TransformGeoNode,
  FormatConvertNode,
  SharpenNode,
  WatermarkNode,
  CropNode,
  AdjustBwNode,
  AdjustLayerNode,
  VisionNode,
  VisionClassifyNode,
  VisionDescribeNode,
  VisionTagNode,
  VisionExtractTextNode,
  GenerateNode,
  VariationNode,
  EditPromptNode,
} from '@connorhoehn/ui-components/pipelines';

export {
  TriggerNode,
  LLMNode,
  TransformNode,
  ConditionNode,
  ActionNode,
  ForkNode,
  JoinNode,
  ApprovalNode,
  ImageSourceNode,
  SaveNode,
  ScatterNode,
  ResizeNode,
  TransformGeoNode,
  FormatConvertNode,
  SharpenNode,
  WatermarkNode,
  CropNode,
  AdjustBwNode,
  AdjustLayerNode,
  VisionNode,
  VisionClassifyNode,
  VisionDescribeNode,
  VisionTagNode,
  VisionExtractTextNode,
  GenerateNode,
  VariationNode,
  EditPromptNode,
};

export { BaseNode, type NodeExecutionState } from '@connorhoehn/ui-components/pipelines';

export const nodeTypes = {
  trigger:                      TriggerNode,
  llm:                          LLMNode,
  transform:                    TransformNode,
  condition:                    ConditionNode,
  action:                       ActionNode,
  fork:                         ForkNode,
  join:                         JoinNode,
  approval:                     ApprovalNode,
  'image-source':               ImageSourceNode,
  'image:save':                 SaveNode,
  scatter:                      ScatterNode,
  // Sharp transforms
  'image:resize':               ResizeNode,
  'image:transform':            TransformGeoNode,
  'image:format-convert':       FormatConvertNode,
  'image:sharpen':              SharpenNode,
  'image:watermark':            WatermarkNode,
  // Crop / adjust
  'image:crop':                 CropNode,
  'image:adjust-bw':            AdjustBwNode,
  'image:adjust-layer':         AdjustLayerNode,
  // Vision analysis
  'image:vision-analyze':       VisionNode,
  'image:vision-classify':      VisionClassifyNode,
  'image:vision-describe':      VisionDescribeNode,
  'image:vision-tag':           VisionTagNode,
  'image:vision-extract-text':  VisionExtractTextNode,
  // Generative AI
  'image:generate':             GenerateNode,
  'image:variation':            VariationNode,
  'image:edit-prompt':          EditPromptNode,
} as const;
