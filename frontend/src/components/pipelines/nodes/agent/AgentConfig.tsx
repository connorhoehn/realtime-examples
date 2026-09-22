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
//
// Migrated off inline styles (was 15 `style={{ }}` sites) onto
// ui-components form composites + Tailwind token classes, following
// TriggerConfig (9cbd0472) and LLMConfig. `AgentNodeData` (types/pipeline.ts)
// is the field vocabulary here — model, prompt, systemPrompt, allowedTools,
// maxTurns, timeoutMs, runtime, contextBudgetTokens.
//
// `runtime` / `contextBudgetTokens` were added for the chat agent-loop
// feature (`docs/design/agent-loops/BRIEF.md` §2-3): its generated
// `chat-agent-loop` pipeline writes `runtime: 'devbox'` and a
// `contextBudgetTokens` (parsed from a trailing `200k`-style token on the
// `/agent` command) onto its agent nodes. Absent `runtime` means 'local',
// so every node written before this existed keeps its byte-identical
// definition — clearing back to Local removes both keys rather than
// writing `runtime: 'local'` explicitly.

import { useState } from 'react';
import {
  Button,
  Checkbox,
  FormField,
  NumberInput,
  Select,
  Stack,
  Textarea,
} from '@connorhoehn/ui-components';
import type { AgentNodeData } from '../../../../types/pipeline';
import {
  AGENT_DEFAULT_MAX_TURNS,
  AGENT_DEFAULT_TIMEOUT_MS,
} from '../../../../types/pipeline';
import CodeEditor from '../../../shared/CodeEditor';

export interface AgentConfigProps {
  data: AgentNodeData;
  onChange: (patch: Partial<AgentNodeData>) => void;
}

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

const RUNTIMES = [
  { value: 'local', label: 'Local' },
  { value: 'devbox', label: 'Devbox' },
] as const;

/** `200000 → '200k'`; anything under 1000 tokens is shown as-is. */
function formatTokensK(n: number): string {
  return n >= 1000 ? `${Math.round(n / 1000)}k` : String(n);
}

export default function AgentConfig({ data, onChange }: AgentConfigProps) {
  const [advancedOpen, setAdvancedOpen] = useState(false);

  const promptMissing = !data.prompt?.trim();
  const allowedTools = data.allowedTools ?? [];
  const toolless = allowedTools.length === 0;
  const isDevbox = data.runtime === 'devbox';

  const toggleTool = (name: string) => {
    const next = allowedTools.includes(name)
      ? allowedTools.filter((t) => t !== name)
      : [...allowedTools, name];
    onChange({ allowedTools: next });
  };

  const setRuntime = (next: 'local' | 'devbox') => {
    // Clearing back to Local removes both keys — `runtime` (absent means
    // local) and `contextBudgetTokens` (devbox-only) — so a definition that
    // never used the devbox runtime stays byte-identical.
    onChange(
      next === 'local'
        ? { runtime: undefined, contextBudgetTokens: undefined }
        : { runtime: 'devbox' },
    );
  };

  return (
    <Stack gap="md" className="px-4 py-3" data-testid="agent-config">
      {/* Model */}
      <FormField
        label="Model"
        hint="Tier alias — resolved to the latest model of that tier at run time."
      >
        {(wiring) => (
          <Select
            {...wiring}
            value={data.model ?? 'sonnet'}
            onChange={(e) => onChange({ model: e.target.value })}
            options={MODELS.map((m) => ({ value: m, label: m }))}
          />
        )}
      </FormField>

      {/* Prompt — the task */}
      <div>
        <FormField label="Task prompt" required>
          {/*
            CodeEditor (frontend/src/components/shared/CodeEditor.tsx)
            predates FormField's wiring contract and doesn't accept an
            external id or aria-describedby — it already carries its own
            aria-label below. Same gap LLMConfig's user-prompt-template
            field documents; out of scope for this migration.

            The hint/error text is rendered as a standalone element below
            rather than via FormField's `hint`/`error` props: the pinned
            ui-components (2.349.0) types `hint` as `string`-only and has
            no `hintTestId`, and the existing test suite asserts on this
            copy via `data-testid="agent-prompt-error"` — same trade-off
            TriggerConfig (9cbd0472) made for its trigger-type help text.
          */}
          {() => (
            <CodeEditor
              value={data.prompt ?? ''}
              onChange={(next) => onChange({ prompt: next })}
              language="template"
              variables={VARIABLES}
              minLines={6}
              aria-label="Task prompt"
            />
          )}
        </FormField>
        {promptMissing ? (
          <div data-testid="agent-prompt-error" className="mt-1 text-[11px] text-danger-fg">
            Task prompt is required.
          </div>
        ) : (
          <div className="mt-1 text-[11px] text-neutral">
            What the agent should accomplish. Supports {'{{ context.* }}'} substitution.
          </div>
        )}
      </div>

      {/* System prompt */}
      <FormField label="System prompt" hint="Optional. Sets the agent's role and standing constraints.">
        {(wiring) => (
          <Textarea
            {...wiring}
            rows={4}
            value={data.systemPrompt ?? ''}
            onChange={(e) => onChange({ systemPrompt: e.target.value })}
          />
        )}
      </FormField>

      {/* Allowed tools — the load-bearing control */}
      <fieldset
        data-testid="agent-tools"
        className={
          'm-0 rounded-lg px-3 pb-3 pt-2.5 ' +
          (toolless ? 'border border-warning-border bg-warning-bg' : 'border border-border bg-surface-inset')
        }
      >
        <legend className="px-1.5 text-[12px] font-semibold text-text-secondary">
          Allowed tools ({allowedTools.length})
        </legend>

        <div
          data-testid="agent-tools-notice"
          className={'mb-2 text-[11px] leading-relaxed ' + (toolless ? 'text-warning-fg' : 'text-text-secondary')}
        >
          {toolless
            ? 'No tools selected — this step runs as a plain completion (toolless: true). The agent starts with an empty tool set, so it can only talk: no reading, writing, or running anything. That makes it an expensive LLM step. Tick a tool to grant it.'
            : 'Only the ticked tools are available to the agent. Everything else is unavailable — the permission layer can narrow this set, never widen it.'}
        </div>

        <Stack gap="sm">
          {TOOL_CATALOG.map((tool) => {
            const checked = allowedTools.includes(tool.name);
            const inputId = `agent-tool-${tool.name}-input`;
            return (
              <label
                key={tool.name}
                htmlFor={inputId}
                className="flex cursor-pointer items-baseline gap-2 text-[12px] text-text-primary"
              >
                <Checkbox
                  id={inputId}
                  data-testid={`agent-tool-${tool.name}`}
                  checked={checked}
                  onChange={() => toggleTool(tool.name)}
                />
                <span className={checked ? 'font-semibold' : 'font-normal'}>{tool.name}</span>
                <span className="text-[11px] text-text-secondary">{tool.blurb}</span>
              </label>
            );
          })}
        </Stack>
      </fieldset>

      {/* Advanced — bounds */}
      <div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => setAdvancedOpen((v) => !v)}
          className="h-auto gap-1 border-none bg-transparent px-0 py-0 text-[12px] font-semibold text-text-secondary hover:bg-transparent"
        >
          <span>{advancedOpen ? '▾' : '▸'}</span> Advanced
        </Button>

        {advancedOpen && (
          <Stack gap="md" className="mt-2">
            <div>
              <FormField
                label="Runtime"
                hint="Devbox runs the loop in an agent-core microVM session shared by every devbox step of the run, instead of `claude -p` in this pod."
              >
                {(wiring) => (
                  <Select
                    {...wiring}
                    value={data.runtime ?? 'local'}
                    onChange={(e) => setRuntime(e.target.value as 'local' | 'devbox')}
                    options={RUNTIMES.map((r) => ({ value: r.value, label: r.label }))}
                  />
                )}
              </FormField>
            </div>

            {isDevbox && (
              <div>
                <FormField label="Context budget (tokens)">
                  {(wiring) => (
                    <NumberInput
                      {...wiring}
                      value={data.contextBudgetTokens}
                      onChange={(v) => onChange({ contextBudgetTokens: v })}
                      onClear={() => onChange({ contextBudgetTokens: undefined })}
                      min={1}
                      step={1000}
                      placeholder="e.g. 200000"
                    />
                  )}
                </FormField>
                {/*
                  Standalone hint, not FormField's `hint` prop, for the same
                  reason Max turns' hint below is standalone: the pinned
                  ui-components (2.349.0) types `hint` as `string`-only and
                  this copy needs the live `k`-shorthand value, which isn't
                  known until data.contextBudgetTokens is read.
                */}
                <div className="mt-1 text-[11px] text-neutral">
                  Devbox only. The loop stops with <code>stopReason: 'budget'</code> once the
                  session's reported context reaches this many tokens
                  {data.contextBudgetTokens
                    ? ` (${formatTokensK(data.contextBudgetTokens)}).`
                    : '.'}{' '}
                  Without one the loop is bounded only by Max turns and Timeout.
                </div>
              </div>
            )}

            <div>
              <FormField label="Max turns">
                {(wiring) => (
                  <NumberInput
                    {...wiring}
                    value={data.maxTurns}
                    onChange={(v) => onChange({ maxTurns: v })}
                    onClear={() => onChange({ maxTurns: undefined })}
                    min={1}
                    placeholder={String(AGENT_DEFAULT_MAX_TURNS)}
                  />
                )}
              </FormField>
              {/*
                Standalone hint, not FormField's `hint` prop: the pinned
                ui-components (2.349.0) types `hint` as `string`-only, and
                this copy embeds a <code> tag. Styled to match FormField's
                own hint (text-[11px] text-neutral).
              */}
              <div className="mt-1 text-[11px] text-neutral">
                Hard ceiling on agent turns. On breach the step fails with stopReason
                {' '}<code>max_turns</code> — it never hangs. Default {AGENT_DEFAULT_MAX_TURNS}.
              </div>
            </div>

            <FormField
              label="Timeout (ms)"
              hint={`Wall-clock ceiling for the whole step. Default ${AGENT_DEFAULT_TIMEOUT_MS.toLocaleString()}ms.`}
            >
              {(wiring) => (
                <NumberInput
                  {...wiring}
                  value={data.timeoutMs}
                  onChange={(v) => onChange({ timeoutMs: v })}
                  onClear={() => onChange({ timeoutMs: undefined })}
                  min={1000}
                  step={1000}
                  placeholder={String(AGENT_DEFAULT_TIMEOUT_MS)}
                />
              )}
            </FormField>
          </Stack>
        )}
      </div>
    </Stack>
  );
}
