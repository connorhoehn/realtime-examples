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
import AdjustBwNode from './adjust-bw/AdjustBwNode';
import AdjustLayerNode from './adjust-layer/AdjustLayerNode';
// Sharp transforms
import ResizeNode from './resize/ResizeNode';
import TransformGeoNode from './transform-geo/TransformGeoNode';
import FormatConvertNode from './format-convert/FormatConvertNode';
import SharpenNode from './sharpen/SharpenNode';
import WatermarkNode from './watermark/WatermarkNode';
// Generative AI
import GenerateNode from './generate/GenerateNode';
import VariationNode from './variation/VariationNode';
import EditPromptNode from './edit-prompt/EditPromptNode';
// Chained vision
import VisionClassifyNode from './vision-classify/VisionClassifyNode';
import VisionDescribeNode from './vision-describe/VisionDescribeNode';
import VisionTagNode from './vision-tag/VisionTagNode';
import VisionExtractTextNode from './vision-extract-text/VisionExtractTextNode';

// image-source and image:save are ported to ui-components (Phase 1 migration).
// Re-import them from there so this registry stays in sync with the SDK.
// TODO: delete local nodes/image-source/ and nodes/save/ after ui-components SDK swap stabilises.
import {
  ImageSourceNode,
  SaveNode,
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
  VisionNode,
  ScatterNode,
  CropNode,
  AdjustBwNode,
  AdjustLayerNode,
  SaveNode,
  ResizeNode,
  TransformGeoNode,
  FormatConvertNode,
  SharpenNode,
  WatermarkNode,
  GenerateNode,
  VariationNode,
  EditPromptNode,
  VisionClassifyNode,
  VisionDescribeNode,
  VisionTagNode,
  VisionExtractTextNode,
  ImageSourceNode,
};

export { default as BaseNode, type NodeExecutionState } from './BaseNode';

export const nodeTypes = {
  trigger:                      TriggerNode,
  llm:                          LLMNode,
  transform:                    TransformNode,
  condition:                    ConditionNode,
  action:                       ActionNode,
  fork:                         ForkNode,
  join:                         JoinNode,
  approval:                     ApprovalNode,
  'image:vision-analyze':       VisionNode,
  scatter:                      ScatterNode,
  'image:crop':                 CropNode,
  'image:adjust-bw':            AdjustBwNode,
  'image:adjust-layer':         AdjustLayerNode,
  'image:save':                 SaveNode,
  // Sharp transforms
  'image:resize':               ResizeNode,
  'image:transform':            TransformGeoNode,
  'image:format-convert':       FormatConvertNode,
  'image:sharpen':              SharpenNode,
  'image:watermark':            WatermarkNode,
  // Generative AI
  'image:generate':             GenerateNode,
  'image:variation':            VariationNode,
  'image:edit-prompt':          EditPromptNode,
  // Chained vision
  'image:vision-classify':      VisionClassifyNode,
  'image:vision-describe':      VisionDescribeNode,
  'image:vision-tag':           VisionTagNode,
  'image:vision-extract-text':  VisionExtractTextNode,
  // Source
  'image-source':               ImageSourceNode,
} as const;
