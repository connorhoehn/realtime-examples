// frontend/src/components/pipelines/nodes/typeMeta.ts
//
// One table of per-node-type presentation: icon, display name, and the short
// "what is this step for" copy.
//
// This lived inside ConfigPanel, which meant it was only reachable when a node
// was selected. Anything else that needs to name a step — the pipeline overview
// in the idle right rail, a summary rendering, an export — had no way to get at
// it. It is presentation data with no React in it, so it lives on its own.

import type { NodeType } from '../../../types/pipeline';

export interface NodeTypeMeta {
  icon: string;
  name: string;
  docs: string;
}

export const TYPE_META: Record<NodeType, NodeTypeMeta> = {
  trigger: {
    icon: '⚡',
    name: 'Trigger',
    docs: 'The entry point of the pipeline. Configure how the pipeline is started — manually, on a document event, on a schedule, or via webhook.',
  },
  llm: {
    icon: '🧠',
    name: 'LLM',
    docs: 'Calls an LLM model with a system + user prompt. Supports variable substitution from pipeline context (e.g. {{context.document.body}}).',
  },
  agent: {
    icon: '🤖',
    name: 'Agent',
    docs: 'Runs a real Claude agent loop — multiple turns with tool use — instead of a single completion. Tools are DEFAULT-DENY: with an empty allowlist the agent gets no tools at all and the step is just an expensive LLM call. Bounded by maxTurns and timeoutMs; a breach fails the step rather than hanging.',
  },
  transform: {
    icon: '🔧',
    name: 'Transform',
    docs: 'Reshape or extract data from pipeline context using JSONPath, template strings, or sandboxed JavaScript.',
  },
  condition: {
    icon: '🔀',
    name: 'Condition',
    docs: 'Branch the pipeline on a boolean expression. The `true` output runs on match, the `false` output otherwise.',
  },
  action: {
    icon: '🎯',
    name: 'Action',
    docs: 'Produce a side effect — update a document, post a comment, notify a user, hit a webhook, or invoke an MCP tool.',
  },
  'mcp-tool': {
    icon: '🛠',
    name: 'MCP Tool',
    docs: 'Invoke a registered MCP (Model Context Protocol) tool by name. Same execution path as an Action with actionType: mcp-tool; surfaced as a palette shortcut.',
  },
  fork: {
    icon: '🍴',
    name: 'Fork',
    docs: 'Split execution into N parallel branches. Use with a Join to wait for all branches to complete.',
  },
  join: {
    icon: '🔗',
    name: 'Join',
    docs: 'Wait for multiple parallel branches to complete and merge their outputs. Supports all / any / n-of-m modes.',
  },
  approval: {
    icon: '✅',
    name: 'Approval',
    docs: 'Pause the pipeline and wait for a human to approve or reject. Supports n-of-m approvers and timeout fallbacks.',
  },
  'image:vision-analyze': {
    icon: '📷',
    name: 'Vision',
    docs: 'Analyze an image with a multimodal LLM. Pulls bytes from the pipeline-images blob store by jsonpath, calls the Anthropic Messages API, and emits the structured result.',
  },
  scatter: {
    icon: '⑂',
    name: 'Scatter',
    docs: 'Fan out execution over an array in context, spawning one concurrent arm per item. Per-arm step records are keyed as <nodeId>:1, <nodeId>:2, etc. Use after a Vision extract step to process each detected region.',
  },
  'image:crop': {
    icon: '✂',
    name: 'Crop',
    docs: 'Crop a rectangular region from a source image using a bounding-box from context. Typically wired after a Scatter node. Optionally persists the cropped image to the blob store.',
  },
  'image:adjust-bw': {
    icon: '◐',
    name: 'Adjust B/W',
    docs: 'Convert a source image to black and white using a configurable greyscale algorithm (luminosity, average, or desaturate) with an optional contrast multiplier.',
  },
  'image:adjust-layer': {
    icon: '𝍩',
    name: 'Adjust Layers',
    docs: 'Apply a composable stack of colour and filter adjustments: brightness, contrast, saturation, hue rotation, and Gaussian blur. Operations are applied top-to-bottom in the configured order.',
  },
  'image:save': {
    icon: '⬇',
    name: 'Save Image',
    docs: 'Write a produced image to a named file in the artifact store. The filename template supports {{scatter.item.label}}, {{scatter.index}}, and {{scatter.parentImageId}} substitutions.',
  },
  // Sharp transforms
  'image:resize': {
    icon: '⤢',
    name: 'Resize',
    docs: 'Resize an image to target width and height using sharp. Configurable fit mode (cover / contain / fill / inside / outside), with optional background fill and without-enlargement guard.',
  },
  'image:transform': {
    icon: '↻',
    name: 'Transform',
    docs: 'Apply a chain of geometric operations to an image: rotate by any angle, flip top-to-bottom, or flop left-to-right. Operations are applied in order.',
  },
  'image:format-convert': {
    icon: '⇌',
    name: 'Format Convert',
    docs: 'Convert an image to JPEG, PNG, WebP, or AVIF. Configurable quality (1–100), lossless mode (WebP/AVIF), and EXIF stripping.',
  },
  'image:sharpen': {
    icon: '◈',
    name: 'Sharpen',
    docs: 'Apply unsharp-mask sharpening via sharp. Sigma controls the Gaussian mask width; m1/m2 tune flat vs. jagged area levels. All params are optional — defaults produce a gentle pass.',
  },
  'image:watermark': {
    icon: '⊕',
    name: 'Watermark',
    docs: 'Composite an overlay image onto a source image using gravity-based placement. Configurable opacity and pixel offset from the gravity anchor.',
  },
  // Generative AI
  'image:generate': {
    icon: '✦',
    name: 'Generate',
    docs: 'Generate an image from a text prompt using Amazon Bedrock Titan Image Generator. When numImages > 1 the step fans out with one arm per image.',
  },
  'image:variation': {
    icon: '⊞',
    name: 'Variation',
    docs: 'Generate N variations of a source image using Amazon Nova Canvas. Always fans out — each variation is a separate arm downstream. Similarity controls how close to the original the variations are.',
  },
  'image:edit-prompt': {
    icon: '✎',
    name: 'Edit Prompt',
    docs: 'Inpaint or outpaint a region of a source image using Amazon Nova Canvas. White pixels in the mask = edit region, black = preserve. Omit the mask for outpainting.',
  },
  'image:upscale': {
    icon: '⤢',
    name: 'Upscale',
    docs: 'Produce a higher-resolution image from a source image, optionally guided by a text prompt. Image in, image out. maxEdge bounds the longest edge of the output.',
  },
  // Dimensions inspection
  'image:dimensions': {
    icon: '⛶',
    name: 'Dimensions',
    docs: 'Inspect a source image and emit its dimensions (width / height / aspect) as structured data. Outputs data, not an image. maxEdge hints how the image is bounded.',
  },
  // Chained vision
  'image:vision-classify': {
    icon: '🏷',
    name: 'Vision Classify',
    docs: 'Classify an image into one of a provided label set using a multimodal LLM (default: Haiku). Returns { label, confidence } in output.extracted.',
  },
  'image:vision-describe': {
    icon: '💬',
    name: 'Vision Describe',
    docs: 'Generate a natural-language caption of an image using a multimodal LLM (default: Haiku). Returns { caption } in output.extracted.',
  },
  'image:vision-tag': {
    icon: '🔖',
    name: 'Vision Tag',
    docs: 'Extract a ranked tag set from an image using a multimodal LLM (default: Haiku). Optionally constrained to a candidate vocabulary. Returns { tags: string[] } in output.extracted.',
  },
  'image:vision-extract-text': {
    icon: '📝',
    name: 'Vision Extract Text',
    docs: 'Extract text from an image (OCR) using a multimodal LLM (default: Sonnet for accuracy). Returns { text, lines } in output.extracted.',
  },
  // Agent-loop step kinds — platform-api registered handlers that this editor
  // gives first-class treatment (config panel, node face, run output card).
  // The copy states what each one does NOT do, because all three are easy to
  // read as doing more than they do: the deck writes a revision but does not
  // publish, the meeting creates a room but books nothing, the agenda writes a
  // page that may end up empty.
  deck: {
    icon: '🖼',
    name: 'Deck',
    docs: 'Renders a validated DeckSpec into a real .pptx and one SVG per slide, and files them as a new revision of a presentation document. Reads the spec from specFrom, an inline spec, or the draft the step before it left in context. If the target document is not a presentation it files a new one rather than overwriting, and names the document it displaced.',
  },
  'meeting:create': {
    icon: '📅',
    name: 'Meeting',
    docs: 'Creates a real room with the named team on it and a proposed start time. It books NO calendar and invites nobody — the output says calendar: none. A team name that matches nothing still creates the room, with no attendees and a notice saying so.',
  },
  'agenda:write': {
    icon: '📋',
    name: 'Agenda',
    docs: 'Turns a drafted agenda into a real page document (max 20 items) and declares it as the run\'s artifact so a later deck step can cite it. Reads the inline agenda first, then agendaFrom, then the draft in context. If the row is created but the body cannot be written it records written: row-only rather than claiming success.',
  },
  // Source
  'image-source': {
    icon: '🖼',
    name: 'Image Source',
    docs: 'Inject an existing image from the blob store into the pipeline context by its imageId. Acts as a source node — no input handle.',
  },
};

// A kind neither table knows: platform-api's consumer-registered step kinds
// (`recording:resolve`, `transcription:transcribe`, `document:apply`) arrive
// in `node.type` and are not `NodeType`. Both lookups came back undefined and
// the panel blanked on selection. They get the server-step pane and a
// server-step header instead.
export const SERVER_STEP_META = (kind: string): NodeTypeMeta => ({
  icon: '⚙',
  name: kind,
  docs: 'A step the server registered with the executor. Its inputs and outputs are fixed; the name, retries and whether it may be skipped are configurable here.',
});

/**
 * True when this kind is one the server registered rather than a built-in
 * node type — i.e. TYPE_META has nothing authored for it and the card, the
 * config pane and the summary all fall back to generic copy.
 */
export function isServerStepKind(type: NodeType | string): boolean {
  return !(type in TYPE_META);
}

/** Presentation for any node type, including server-registered step kinds. */
export function metaFor(type: NodeType | string): NodeTypeMeta {
  return (TYPE_META as Partial<Record<string, NodeTypeMeta>>)[type]
    ?? SERVER_STEP_META(type);
}
