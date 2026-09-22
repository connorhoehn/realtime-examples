// frontend/src/components/pipelines/nodes/index.ts
//
// Registry of React Flow node components for the pipeline editor canvas.
// Consumed by the editor via `<ReactFlow nodeTypes={nodeTypes} />`.
//
// Phase 2b+2c migration: all image/vision/transform/generative nodes are now
// re-imported from @connorhoehn/ui-components. Local copies are deprecated —
// see the DEPRECATED comment at the top of each local file.

// Phase 1 migration — image-source, image:save, scatter re-imported from ui-components.
// Phase 2b+2c migration — all remaining image pipeline nodes re-imported from ui-components.
// Phase 3 (2026-06-10, ui-components v2.34.0+): the 8 canonical node
// components (trigger/llm/transform/condition/action/fork/join/approval)
// are now ALSO imported from ui-components. The earlier blocker — imported
// nodes read ui-components' bundled PipelineRunsContext, which has no
// provider here, freezing faces at 'idle' — is resolved by the
// PipelineNodeRuntimeProvider host seam: gateway mounts
// ../context/NodeRuntimeBridge.tsx (inside PipelineEditorPage), which feeds
// the gateway runs store + retryFromStep into ui-components'
// useLatestStepForNode / useRetryFromStep. Live state, replay `_state`
// stamping, `_pausedAtBreakpoint`, retry pills, and fork/join dynamic
// handles all behave identically (verified against the pinned source,
// 034de2b). Local Config panels remain in ./<type>/ — only the Node faces
// migrated.
import {
  TriggerNode,
  LLMNode,
  AgentNode,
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
  DimensionsNode,
  UpscaleNode,
  ServerStepNode,
} from '@connorhoehn/ui-components/pipelines';

export {
  TriggerNode,
  LLMNode,
  AgentNode,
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
  DimensionsNode,
  UpscaleNode,
};

export { BaseNode, ServerStepNode, type NodeExecutionState } from '@connorhoehn/ui-components/pipelines';

// Agent-loop step kinds. Unlike the 30 above, these are NOT library node
// components — platform-api registers their handlers and the library has never
// heard of them. They are local faces built from the library's own `BaseNode`
// + `categoryFor`/`portCls` (the shape every node face here had before the
// canonical eight moved into ui-components), so they carry the same live-state
// wiring, breakpoint dots and retry pills as the imported ones.
//
// Registering them here is what stops `rfTypeFor` mapping them onto
// `ServerStepNode`: a `deck` node drew a bare kind string with no hint of
// whether it had produced a deck, on a canvas whose whole job is to say what
// each step did.
import DeckNode from './deck/DeckNode';
import MeetingNode from './meeting/MeetingNode';
import AgendaNode from './agenda/AgendaNode';

export { DeckNode, MeetingNode, AgendaNode };

/**
 * The registry key the canvas draws consumer-registered kinds under. A
 * definition node whose `type` is not a key of `nodeTypes` — platform-api's
 * `recording:resolve`, `transcription:transcribe`, `document:apply` — maps to
 * this on the way onto the canvas (`rfTypeFor` in PipelineCanvas). Namespaced
 * so no kind a host could register collides with it.
 */
export const SERVER_STEP_RF_TYPE = '__server-step' as const;

export const nodeTypes = {
  trigger:                      TriggerNode,
  llm:                          LLMNode,
  agent:                        AgentNode,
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
  'image:dimensions':           DimensionsNode,
  'image:upscale':              UpscaleNode,
  // Agent-loop step kinds (platform-api registered; local faces)
  deck:                         DeckNode,
  'meeting:create':             MeetingNode,
  'agenda:write':               AgendaNode,
  [SERVER_STEP_RF_TYPE]:        ServerStepNode,
} as const;
