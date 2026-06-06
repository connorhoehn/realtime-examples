// frontend/src/components/pipelines/nodes/docsContent.tsx
//
// Inline help copy shown in the ConfigPanel "Docs" tab for each of the 8 node
// types. Content is derived from PIPELINES_PLAN.md §5 (node spec) and §18.10
// (UI/help). Pithy, direct; intended as in-product reference — not prose docs.
//
// Shape: a flat Record<NodeType, ReactNode>. The ConfigPanel applies its own
// prose styling (font size, line-height, <h4> border) via inline styles on
// the container, so the JSX here is semantic-only.

import type { ReactNode } from 'react';
import type { NodeType } from '../../../types/pipeline';

const docsContent: Record<NodeType, ReactNode> = {
  // -------------------------------------------------------------------------
  // Trigger
  // -------------------------------------------------------------------------
  trigger: (
    <>
      <h4>What it does</h4>
      <p>The entry point of every pipeline. Every pipeline has exactly one trigger.</p>

      <h4>Trigger types</h4>
      <ul>
        <li><code>manual</code> — started by clicking Run in the editor.</li>
        <li><code>document.finalize</code> / <code>document.submit</code> / <code>document.comment</code> — fires on doc lifecycle events for a given document type.</li>
        <li><code>schedule</code> — cron expression (e.g. <code>0 9 * * 1-5</code>).</li>
        <li><code>webhook</code> — inbound HTTP POST at the configured path.</li>
      </ul>

      <h4>Fields</h4>
      <ul>
        <li><code>triggerType</code> — one of the above.</li>
        <li><code>documentTypeId</code> — required for <code>document.*</code>.</li>
        <li><code>schedule</code> / <code>webhookPath</code> — per type.</li>
      </ul>

      <h4>Wiring</h4>
      <p>One output handle <code>out</code> that fires downstream with <code>{'{ trigger, payload }'}</code> as the initial context.</p>
    </>
  ),

  // -------------------------------------------------------------------------
  // LLM
  // -------------------------------------------------------------------------
  llm: (
    <>
      <h4>What it does</h4>
      <p>Calls an LLM with a prompt template filled from pipeline context.</p>

      <h4>Provider &amp; model</h4>
      <ul>
        <li><code>anthropic</code> — Claude models (e.g. <code>claude-sonnet-4-6</code>).</li>
        <li><code>bedrock</code> — same models via AWS Bedrock.</li>
      </ul>

      <h4>Prompt templates</h4>
      <p>Interpolate with <code>{'{{ context.steps.X.output }}'}</code> or any dotted path into the run context.</p>

      <h4>Streaming</h4>
      <p>Toggle on to emit <code>pipeline.llm.token</code> events as text arrives; off for a single response.</p>

      <h4>Errors</h4>
      <p>The <code>error</code> handle routes downstream on LLM failure — retried per <code>RetryManager</code> policy before surfacing here.</p>
    </>
  ),

  // -------------------------------------------------------------------------
  // Transform
  // -------------------------------------------------------------------------
  transform: (
    <>
      <h4>What it does</h4>
      <p>Pure data transform — JSONPath, template string, or sandboxed JavaScript. No side effects.</p>

      <h4>When to use each</h4>
      <ul>
        <li><code>jsonpath</code> — extract a value, e.g. <code>$.document.body.sections[0]</code>.</li>
        <li><code>template</code> — shape a string from context, e.g. <code>{'Hi {{context.user.name}}'}</code>.</li>
        <li><code>javascript</code> — arbitrary logic; runs in an isolated sandbox with <code>context</code> as input.</li>
      </ul>

      <h4>Output</h4>
      <p><code>outputKey</code> scopes the result into <code>context.{'{outputKey}'}</code>. Leave blank to merge into the root context.</p>
    </>
  ),

  // -------------------------------------------------------------------------
  // Condition
  // -------------------------------------------------------------------------
  condition: (
    <>
      <h4>What it does</h4>
      <p>Branches the flow based on a boolean expression evaluated over context.</p>

      <h4>Expression language</h4>
      <p>JSONPath lookups combined with booleans and comparisons, e.g. <code>$.llm.output.sentiment == "positive"</code> or <code>$.score &gt; 0.8 &amp;&amp; $.reviewed</code>.</p>

      <h4>Wiring</h4>
      <p>Two output handles: <code>true</code> and <code>false</code>. Connected branches run; unconnected branches are skipped and their step is marked <code>skipped</code>.</p>
    </>
  ),

  // -------------------------------------------------------------------------
  // Action
  // -------------------------------------------------------------------------
  action: (
    <>
      <h4>What it does</h4>
      <p>Performs a side-effect: updates a doc, posts a comment, notifies, calls a webhook, or invokes an MCP tool.</p>

      <h4>Subtypes</h4>
      <ul>
        <li><code>update-document</code> — patch a document's body.</li>
        <li><code>post-comment</code> — append a comment thread entry.</li>
        <li><code>notify</code> — push notification to users/roles.</li>
        <li><code>webhook</code> — outbound HTTP request.</li>
        <li><code>mcp-tool</code> — invoke a registered MCP tool by name.</li>
      </ul>

      <h4>Idempotent flag</h4>
      <p>If <code>idempotent</code> is true, retries are safe after partial completion — the runtime may re-invoke the action without guarding against duplicates.</p>

      <h4>Errors</h4>
      <p>The <code>error</code> handle routes on failure (after retries), or fails the run if <code>onError</code> is <code>fail-run</code>.</p>
    </>
  ),

  // -------------------------------------------------------------------------
  // Fork
  // -------------------------------------------------------------------------
  fork: (
    <>
      <h4>What it does</h4>
      <p>Splits the flow into N parallel branches that all run concurrently against the same context snapshot.</p>

      <h4>Branch count</h4>
      <p>2-8 branches. Each branch exposes a handle <code>branch-0</code>, <code>branch-1</code>, etc.</p>

      <h4>Downstream</h4>
      <p>Typically paired with a <code>Join</code> to merge results. Without a Join, each branch terminates independently and the run completes when all tails finish.</p>
    </>
  ),

  // -------------------------------------------------------------------------
  // Join
  // -------------------------------------------------------------------------
  join: (
    <>
      <h4>What it does</h4>
      <p>Combines N parallel branches back into one flow.</p>

      <h4>Modes</h4>
      <ul>
        <li><code>all</code> — wait for every input.</li>
        <li><code>any</code> — fire as soon as the first input arrives; later inputs are ignored.</li>
        <li><code>n_of_m</code> — fire after <code>n</code> of <code>m</code> inputs complete.</li>
      </ul>

      <h4>Merge strategies</h4>
      <ul>
        <li><code>deep-merge</code> — recursive object merge.</li>
        <li><code>array-collect</code> — collect each branch's output into an array.</li>
        <li><code>last-writer-wins</code> — final branch to arrive replaces prior values.</li>
      </ul>

      <h4>Partial failures (§17.2)</h4>
      <p>In <code>all</code> mode a failed branch fails the run. In <code>any</code>/<code>n_of_m</code> failed branches count against the required total — the Join fires as soon as enough successes arrive.</p>
    </>
  ),

  // -------------------------------------------------------------------------
  // Approval
  // -------------------------------------------------------------------------
  approval: (
    <>
      <h4>What it does</h4>
      <p>Blocks the pipeline waiting for human approval. The run enters <code>awaiting_approval</code> until decisions are recorded.</p>

      <h4>Approvers</h4>
      <p>A list of users or roles. <code>requiredCount</code> controls how many approvals are needed (n-of-m).</p>

      <h4>Timeout</h4>
      <p>Optional <code>timeoutMs</code> with <code>timeoutAction</code> of <code>reject</code> or <code>approve</code> — decides the outcome if no one responds in time.</p>

      <h4>Wiring</h4>
      <p>Two output handles: <code>approved</code> and <code>rejected</code>. The flow resumes down the matching branch.</p>
    </>
  ),

  // -------------------------------------------------------------------------
  // Vision
  // -------------------------------------------------------------------------
  'image:vision-analyze': (
    <>
      <h4>What it does</h4>
      <p>Spawns the Claude Code CLI to analyze an image file and returns either a freeform caption or a structured JSON object validated against your schema. The CLI streams tokens, which surface on the canvas footer as the response builds.</p>

      <h4>Where the image comes from</h4>
      <p>The node does NOT carry image bytes. The <code>imageRefPath</code> is a JSONPath into pipeline context. The value at that path must be either:</p>
      <ul>
        <li>a string imageId (e.g. <code>"img_abc"</code>), or</li>
        <li>an object with an <code>imageId</code> field (e.g. <code>&#123; imageId: "img_abc" &#125;</code>)</li>
      </ul>
      <p>Upload images via <code>POST /api/images</code> first; that route returns an <code>imageId</code> the rest of the pipeline can reference. The Run modal does this automatically for manual triggers.</p>

      <h4>Caption mode vs extract mode</h4>
      <ul>
        <li><strong>Caption</strong> (no output schema) — freeform analysis text on the result's <code>caption</code> field.</li>
        <li><strong>Extract</strong> (with schema) — strict JSON object on the result's <code>extracted</code> field. The system prompt is augmented with schema instructions; a single corrective retry fires on malformed output.</li>
      </ul>

      <h4>Events emitted</h4>
      <ul>
        <li><code>pipeline:image:vision:started</code> — when the call begins.</li>
        <li><code>pipeline:image:vision:token</code> — per-chunk text delta as the CLI streams; drives the live response preview.</li>
        <li><code>pipeline:image:vision:analyzed</code> — on success; carries the full result + usage tokens + cost.</li>
        <li><code>pipeline:image:vision:failed</code> — on any failure path with a typed <code>reason</code> + CLI stderr in <code>error</code>.</li>
      </ul>

      <h4>Operator notes</h4>
      <p>Requires the Claude Code CLI on platform-api's PATH (inherits the operator's OAuth session — no API key needed). See <code>docs/vision-PROVISIONING.md</code> for DDB provisioning + CLI auth troubleshooting.</p>
    </>
  ),

  // -------------------------------------------------------------------------
  // Scatter
  // -------------------------------------------------------------------------
  scatter: (
    <>
      <h4>What it does</h4>
      <p>
        Fans out execution over an array in pipeline context, spawning one
        concurrent arm per element. Each arm carries its item at{' '}
        <code>{'$.scatter.<itemAlias>'}</code> (default: <code>$.scatter.item</code>).
      </p>

      <h4>Fields</h4>
      <ul>
        <li>
          <code>itemsPath</code> <strong>(required)</strong> — JSONPath into context
          resolving to an array (e.g. <code>$.steps.visionAnalyze.output.extracted.regions</code>).
        </li>
        <li>
          <code>itemAlias</code> — per-arm context key; defaults to <code>item</code>.
        </li>
        <li>
          <code>maxConcurrency</code> — cap on simultaneous arms; defaults to 4.
          Increase for CPU-bound work; decrease to protect downstream rate limits.
        </li>
      </ul>

      <h4>Per-arm step records</h4>
      <p>
        The executor emits a <code>pipeline:step:fanout</code> event and records
        per-arm <code>StepExecution</code> rows keyed as{' '}
        <code>&lt;nodeId&gt;:1</code>, <code>&lt;nodeId&gt;:2</code>, etc. The
        canvas currently surfaces only the bare <code>nodeId</code> step; Phase 2
        will add virtual-children for arm-level visibility.
      </p>

      <h4>Wiring</h4>
      <p>
        One input <code>in</code>, one output <code>out</code>. The output fires
        once per arm with the arm's item in context. Wire the output to a{' '}
        <strong>Crop</strong> or <strong>Vision</strong> node to process each
        region independently.
      </p>
    </>
  ),

  // -------------------------------------------------------------------------
  // Image crop
  // -------------------------------------------------------------------------
  'image:crop': (
    <>
      <h4>What it does</h4>
      <p>
        Crops a rectangular region from a source image using a bounding box
        pulled from context. Optionally persists the cropped output to the
        ImageBlobStore so downstream steps can reference it by imageId.
      </p>

      <h4>Fields</h4>
      <ul>
        <li>
          <code>sourceImagePath</code> — JSONPath to the source imageId.
          Server default: <code>$.scatter.parentImageId</code>.
        </li>
        <li>
          <code>bboxPath</code> — JSONPath to a{' '}
          <code>{'{ x, y, width, height }'}</code> object in pixels.
          Server default: <code>$.scatter.item.bbox</code>.
        </li>
        <li>
          <code>bbox</code> — hardcoded bounding box (written by Freeze Run to
          bake arm bboxes into a deterministic sibling definition).
        </li>
        <li>
          <code>materialize</code> — persist the crop (default: true). Set
          false for ephemeral crops consumed immediately by the next step.
        </li>
      </ul>

      <h4>Events emitted</h4>
      <ul>
        <li>
          <code>pipeline:step:image:produced</code> — on success; carries{' '}
          <code>imageId</code>, <code>width</code>, <code>height</code>,{' '}
          <code>mimeType</code>, and the source <code>bbox</code>. The canvas
          footer displays the bbox coordinates.
        </li>
      </ul>

      <h4>Scatter-arm awareness</h4>
      <p>
        In a scatter context, per-arm executions are keyed as{' '}
        <code>&lt;nodeId&gt;:1</code>, <code>&lt;nodeId&gt;:2</code>, etc.
        The canvas thumbnail currently shows the first arm's output; Phase 2
        virtual-children will expose all arms.
      </p>
    </>
  ),

  // -------------------------------------------------------------------------
  // Image adjust B/W
  // -------------------------------------------------------------------------
  'image:adjust-bw': (
    <>
      <h4>What it does</h4>
      <p>
        Converts a colour source image to greyscale using a configurable
        algorithm, then applies an optional contrast multiplier. Emits a
        black-and-white output image via <code>pipeline:step:image:produced</code>.
      </p>

      <h4>Fields</h4>
      <ul>
        <li>
          <code>sourceImagePath</code> — JSONPath to the source imageId.
          Server default: <code>$.scatter.parentImageId</code>.
        </li>
        <li>
          <code>algorithm</code> — greyscale conversion method:
          <ul>
            <li><code>luminosity</code> (default) — 0.21R + 0.72G + 0.07B, perceptually accurate.</li>
            <li><code>average</code> — (R+G+B)/3, fast and flat.</li>
            <li><code>desaturate</code> — (max+min)/2, Lightness channel.</li>
          </ul>
        </li>
        <li>
          <code>contrast</code> — multiplier applied after conversion (default 1 = no change).
        </li>
      </ul>

      <h4>Wiring</h4>
      <p>
        Input <code>in</code>, outputs <code>out</code> (success) and{' '}
        <code>error</code> (failure). Wire <code>out</code> to a Crop, Save, or
        further transform step.
      </p>
    </>
  ),

  // -------------------------------------------------------------------------
  // Image adjust layer
  // -------------------------------------------------------------------------
  'image:adjust-layer': (
    <>
      <h4>What it does</h4>
      <p>
        Applies a composable stack of colour and filter operations to a source
        image. Operations are applied top-to-bottom in order. Emits the adjusted
        image via <code>pipeline:step:image:produced</code>.
      </p>

      <h4>Layer kinds</h4>
      <ul>
        <li><code>brightness</code> — multiply pixel luminance (1 = no change).</li>
        <li><code>contrast</code> — multiply contrast (1 = no change).</li>
        <li><code>saturation</code> — multiply saturation (0 = greyscale, 1 = no change).</li>
        <li><code>hue</code> — rotate hue in degrees (–360 to 360).</li>
        <li><code>blur</code> — Gaussian blur radius in pixels.</li>
      </ul>

      <h4>Fields</h4>
      <ul>
        <li>
          <code>sourceImagePath</code> — JSONPath to the source imageId.
        </li>
        <li>
          <code>layers</code> <strong>(required)</strong> — ordered list of{' '}
          adjustment operations; must have at least one entry.
        </li>
      </ul>
    </>
  ),

  // -------------------------------------------------------------------------
  // Image save
  // -------------------------------------------------------------------------
  'image:save': (
    <>
      <h4>What it does</h4>
      <p>
        Writes a produced image to a named file in the artifact store. The
        filename is generated from a template that can embed scatter context
        variables, making each output uniquely identifiable.
      </p>

      <h4>Fields</h4>
      <ul>
        <li>
          <code>sourceImagePath</code> — JSONPath to the source imageId.
          Server default: <code>$.scatter.parentImageId</code>.
        </li>
        <li>
          <code>filenameTemplate</code> — output filename. Supports:
          <ul>
            <li><code>{'{{scatter.item.label}}'}</code> — the scatter arm's label field.</li>
            <li><code>{'{{scatter.index}}'}</code> — the arm index (1-based).</li>
            <li><code>{'{{scatter.parentImageId}}'}</code> — source image id.</li>
          </ul>
          Default: <code>{'crop-{{scatter.index}}.png'}</code>.
        </li>
      </ul>

      <h4>Wiring</h4>
      <p>
        Input <code>in</code>, outputs <code>out</code> (success with{' '}
        <code>filename</code> written to step output) and <code>error</code>.
      </p>
    </>
  ),
};

export default docsContent;
