// frontend/src/components/pipelines/nodes/agent/AgentConfig.tsx
//
// Config panel for `agent` nodes — a real Claude agent loop (multi-turn,
// tool use) run via `claude -p`. Authored against the shared agent-step
// contract v1; see `AgentNodeData` in types/pipeline.ts.
//
// Deliberately shaped like LLMConfig (same tokens, same required-dot, same
// inline-error placement) so the two model-backed nodes feel like one
// family. The one place it diverges is the tool allowlist, which is the
// whole reason this node type exists:
//
//   DEFAULT-DENY. An empty allowlist is a legal, saveable configuration
//   that leaves the agent with NO tools — at which point the loop
//   degenerates to a single expensive completion and the step records
//   `toolless: true`. That is exactly the failure mode an author cannot
//   see from a checkbox grid alone, so the panel states it in words and
//   keeps a live count in the section header.
//
// HOW THE DENY IS ACTUALLY ENFORCED (platform-api 71e075f, probed live
// against CLI 2.1.197). `--allowedTools` is NOT default-deny: with no
// allowlist flag the CLI happily invoked Read, and `--tools Bash` still
// let it invoke Bash. The real gate is `--tools`, which controls tool
// AVAILABILITY — the backend now always passes `--tools ""` when the
// allowlist is empty, so the agent starts with a genuinely empty tool set.
// With an allowlist it passes both, and the permission layer can only
// NARROW an already-available tool, never grant one.
//
// So the copy below is a statement of fact, not an aspiration — which is
// why it names the recorded `toolless: true` rather than hedging.

import { useState } from 'react';
import type { CSSProperties } from 'react';
import type { AgentNodeData } from '../../../../types/pipeline';
import {
  AGENT_DEFAULT_MAX_TURNS,
  AGENT_DEFAULT_TIMEOUT_MS,
} from '../../../../types/pipeline';
import { fieldStyle, colors } from '../../../../constants/styles';
import CodeEditor from '../../../shared/CodeEditor';

export interface AgentConfigProps {
  data: AgentNodeData;
  onChange: (patch: Partial<AgentNodeData>) => void;
}

const labelStyle: CSSProperties = { fontSize: 12, fontWeight: 600, color: colors.textSecondary };
const requiredDot: CSSProperties = { color: '#dc2626', marginLeft: 4 };
const helpStyle: CSSProperties = { fontSize: 11, color: colors.textTertiaryStrong, marginTop: 2 };
const errorStyle: CSSProperties = { fontSize: 11, color: '#dc2626', marginTop: 2 };

/**
 * Model aliases, not pinned ids. `claude --model sonnet` resolves the latest
 * of each tier server-side, so the frontend never chases model-ID bumps.
 */
const MODELS = ['sonnet', 'opus', 'haiku'] as const;

/**
 * The tools the executor is able to grant. Kept as a literal catalog rather
 * than a free-text field so an author cannot typo their way into a silently
 * denied tool — an unknown name would just be dropped by the executor and
 * the step would look tool-less for no visible reason.
 */
const TOOL_CATALOG: ReadonlyArray<{ name: string; blurb: string }> = [
  { name: 'Read',      blurb: 'Read a file from the workspace' },
  { name: 'Write',     blurb: 'Create or overwrite a file' },
  { name: 'Edit',      blurb: 'Modify an existing file in place' },
  { name: 'Bash',      blurb: 'Run a shell command' },
  { name: 'Glob',      blurb: 'Find files by name pattern' },
  { name: 'Grep',      blurb: 'Search file contents' },
  { name: 'WebFetch',  blurb: 'Fetch a URL' },
  { name: 'WebSearch', blurb: 'Search the web' },
];

// Variables that actually exist at run time.
//
// These were `context.doc.body`, `context.doc.title` and
// `context.trigger.userId`. None of them is real: nothing in platform-api
// writes a `doc` or a `trigger` key, and these are CLICKABLE pills that paste
// straight into the prompt — so clicking one produced a template that
// substituted to nothing, silently, at run time.
//
// What is always true, from the executor's `accumulateContext`: every step's
// output is recorded under its own id at `context.steps.<id>`, and an output
// that is a plain object is also merged into the root. The real document
// pipelines therefore read `context.documentOutline`, `context.instruction`
// and `context.requestedByName` — root-merged keys from the steps before them.
//
// Beyond `context.steps` the keys depend on which steps run in THIS pipeline,
// so the list stays short and honest rather than long and invented.
const VARIABLES = [
  'context.steps',
  'context.documentOutline',
  'context.instruction',
  'context.requestedByName',
];

export default function AgentConfig({ data, onChange }: AgentConfigProps) {
  const [advancedOpen, setAdvancedOpen] = useState(false);

  const promptMissing = !data.prompt?.trim();
  const allowedTools = data.allowedTools ?? [];
  const toolless = allowedTools.length === 0;

  const toggleTool = (name: string) => {
    const next = allowedTools.includes(name)
      ? allowedTools.filter((t) => t !== name)
      : [...allowedTools, name];
    onChange({ allowedTools: next });
  };

  return (
    <div
      data-testid="agent-config"
      style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: '12px 16px' }}
    >
      {/* Model */}
      <div>
        <label style={labelStyle} htmlFor="agent-model">Model</label>
        <select
          id="agent-model"
          style={{ ...fieldStyle, marginTop: 4 }}
          value={data.model ?? 'sonnet'}
          onChange={(e) => onChange({ model: e.target.value })}
        >
          {MODELS.map((m) => (
            <option key={m} value={m}>{m}</option>
          ))}
        </select>
        <div style={helpStyle}>Tier alias — resolved to the latest model of that tier at run time.</div>
      </div>

      {/* Prompt — the task */}
      <div>
        <label style={labelStyle}>Task prompt<span style={requiredDot}>●</span></label>
        <div style={{ marginTop: 4 }}>
          <CodeEditor
            value={data.prompt ?? ''}
            onChange={(next) => onChange({ prompt: next })}
            language="template"
            variables={VARIABLES}
            minLines={6}
            aria-label="Task prompt"
          />
        </div>
        {promptMissing
          ? <div data-testid="agent-prompt-error" style={errorStyle}>Task prompt is required.</div>
          : <div style={helpStyle}>What the agent should accomplish. Supports {'{{ context.* }}'} substitution.</div>
        }
      </div>

      {/* System prompt */}
      <div>
        <label style={labelStyle} htmlFor="agent-system-prompt">System prompt</label>
        <textarea
          id="agent-system-prompt"
          style={{
            ...fieldStyle,
            marginTop: 4,
            minHeight: 64,
            resize: 'vertical',
            fontFamily: 'inherit',
          }}
          value={data.systemPrompt ?? ''}
          onChange={(e) => onChange({ systemPrompt: e.target.value })}
        />
        <div style={helpStyle}>Optional. Sets the agent's role and standing constraints.</div>
      </div>

      {/* Allowed tools — the load-bearing control */}
      <fieldset
        data-testid="agent-tools"
        style={{
          border: `1px solid ${toolless ? '#f59e0b' : colors.border}`,
          borderRadius: 8,
          padding: '10px 12px 12px',
          margin: 0,
          background: toolless ? '#fffbeb' : colors.surfaceInset,
        }}
      >
        <legend style={{ ...labelStyle, padding: '0 6px' }}>
          Allowed tools ({allowedTools.length})
        </legend>

        <div
          data-testid="agent-tools-notice"
          style={{
            fontSize: 11,
            lineHeight: 1.5,
            color: toolless ? '#92400e' : colors.textTertiaryStrong,
            marginBottom: 8,
          }}
        >
          {toolless
            ? 'No tools selected — this step runs as a plain completion (toolless: true). The agent starts with an empty tool set, so it can only talk: no reading, writing, or running anything. That makes it an expensive LLM step. Tick a tool to grant it.'
            : 'Only the ticked tools are available to the agent. Everything else is unavailable — the permission layer can narrow this set, never widen it.'}
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {TOOL_CATALOG.map((tool) => {
            const checked = allowedTools.includes(tool.name);
            return (
              <label
                key={tool.name}
                style={{
                  display: 'flex',
                  alignItems: 'baseline',
                  gap: 8,
                  fontSize: 12,
                  color: colors.textPrimary,
                  cursor: 'pointer',
                }}
              >
                <input
                  type="checkbox"
                  data-testid={`agent-tool-${tool.name}`}
                  checked={checked}
                  onChange={() => toggleTool(tool.name)}
                />
                <span style={{ fontWeight: checked ? 600 : 400 }}>{tool.name}</span>
                <span style={{ fontSize: 11, color: colors.textTertiaryStrong }}>{tool.blurb}</span>
              </label>
            );
          })}
        </div>
      </fieldset>

      {/* Advanced — bounds */}
      <div>
        <button
          type="button"
          onClick={() => setAdvancedOpen((v) => !v)}
          style={{
            background: 'none',
            border: 'none',
            padding: 0,
            cursor: 'pointer',
            fontFamily: 'inherit',
            fontSize: 12,
            fontWeight: 600,
            color: colors.textSecondary,
            display: 'flex',
            alignItems: 'center',
            gap: 4,
          }}
        >
          <span>{advancedOpen ? '▾' : '▸'}</span> Advanced
        </button>

        {advancedOpen && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 8 }}>
            <div>
              <label style={labelStyle} htmlFor="agent-max-turns">Max turns</label>
              <input
                id="agent-max-turns"
                type="number"
                min={1}
                style={{ ...fieldStyle, marginTop: 4 }}
                value={data.maxTurns ?? ''}
                placeholder={String(AGENT_DEFAULT_MAX_TURNS)}
                onChange={(e) => {
                  const v = e.target.value;
                  onChange({ maxTurns: v === '' ? undefined : parseInt(v, 10) });
                }}
              />
              <div style={helpStyle}>
                Hard ceiling on agent turns. On breach the step fails with stopReason
                {' '}<code>max_turns</code> — it never hangs. Default {AGENT_DEFAULT_MAX_TURNS}.
              </div>
            </div>

            <div>
              <label style={labelStyle} htmlFor="agent-timeout-ms">Timeout (ms)</label>
              <input
                id="agent-timeout-ms"
                type="number"
                min={1000}
                step={1000}
                style={{ ...fieldStyle, marginTop: 4 }}
                value={data.timeoutMs ?? ''}
                placeholder={String(AGENT_DEFAULT_TIMEOUT_MS)}
                onChange={(e) => {
                  const v = e.target.value;
                  onChange({ timeoutMs: v === '' ? undefined : parseInt(v, 10) });
                }}
              />
              <div style={helpStyle}>
                Wall-clock ceiling for the whole step. Default {AGENT_DEFAULT_TIMEOUT_MS.toLocaleString()}ms.
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
