// frontend/src/components/pipelines/nodes/join/JoinConfig.tsx
//
// Config panel for Join nodes. See PIPELINES_PLAN.md §18.10.
//
// The current-input count is read from the definition's edges. It used to be
// the literal string "TBD" with a note saying it would be derived "once the
// canvas is connected" — which never happened, so a connected join still
// reported TBD. The panel is handed only `data`, which carries no node id, but
// it renders for the SELECTED node, so the editor context has the id it needs.
//
// Migrated off inline styles onto ui-components form composites + Tailwind
// token classes, following TriggerConfig/LLMConfig/AgentConfig.

import { useContext, useMemo } from 'react';
import { Chip, FormField, NumberInput, RadioGroup, Stack } from '@connorhoehn/ui-components/shared';
import { InlinePanel } from '@connorhoehn/ui-components';
import type { RadioOption } from '@connorhoehn/ui-components/shared';
import type { JoinNodeData, JoinMode, JoinMergeStrategy } from '../../../../types/pipeline';
import { PipelineEditorContext } from '../../context/PipelineEditorContext';

export interface JoinConfigProps {
  data: JoinNodeData;
  onChange: (patch: Partial<JoinNodeData>) => void;
}

// Written from the executor's own firing predicate and merge, because the
// question these settings actually raise is what happens to the branches that
// did not arrive, and what happens when two of them set the same key. The old
// hints answered neither — and `array-collect` named a context key,
// `joinInputs`, that the executor has never written.
const MODE_OPTIONS: RadioOption<JoinMode>[] = [
  {
    value: 'all',
    label: 'All',
    description:
      'Waits for every branch wired in to report. A branch that fails still counts as reported, so one failure cannot hang the join.',
  },
  {
    value: 'any',
    label: 'Any',
    description:
      'Fires on the first branch to succeed and does not wait for the rest. If every branch reports and all of them failed, it fires anyway so the failure is visible.',
  },
  {
    value: 'n_of_m',
    label: 'N of M',
    description: 'Fires once N branches have succeeded. Gives up as soon as too few are left for N to be reachable.',
  },
];

// Only the branches that SUCCEEDED are merged, whichever strategy is chosen.
const STRATEGY_OPTIONS: RadioOption<JoinMergeStrategy>[] = [
  {
    value: 'deep-merge',
    label: 'Deep merge',
    description: 'Combines the branches key by key, descending into nested objects. When two set the same key, the later branch wins.',
  },
  {
    value: 'array-collect',
    label: 'Array collect',
    description: 'Keeps the branches separate as a list at context.joined — nothing is overwritten, and you index into it downstream.',
  },
  {
    value: 'last-writer-wins',
    label: 'Last writer wins',
    description: 'Top-level keys only: each branch replaces the whole value the one before it set. Simplest, and loses nested detail.',
  },
];

export default function JoinConfig({ data, onChange }: JoinConfigProps) {
  // The panel renders for the SELECTED node, so `selectedNodeId` is this join.
  // Config components are handed only `data`, which carries no id — and without
  // an id this box could only ever say "TBD", which is what it shipped saying.
  const editor = useContext(PipelineEditorContext);
  const incoming = useMemo(() => {
    const id = editor?.selectedNodeId;
    const edges = editor?.definition?.edges;
    if (!id || !edges) return null;
    return edges.filter((e) => e.target === id).length;
  }, [editor?.selectedNodeId, editor?.definition?.edges]);

  return (
    <Stack gap="md" className="px-4 py-3">
      {/* Mode */}
      <div>
        <FormField label="Mode" required>
          {/* RadioGroup owns its own option ids and has no single `id` prop
              for FormField's wiring to target — ignored here the same way
              AgentConfig ignores it for CodeEditor. */}
          {() => (
            <RadioGroup
              name="join-mode"
              value={data.mode}
              onChange={(v) => onChange({ mode: v })}
              options={MODE_OPTIONS}
            />
          )}
        </FormField>

        {data.mode === 'n_of_m' && (
          <div className="mt-2">
            <FormField
              label="N"
              hint="How many branches must succeed before this join fires. M is the number of branches wired into it — set N higher than that and the executor treats it as all of them."
            >
              {(wiring) => (
                <NumberInput
                  {...wiring}
                  value={data.n ?? 1}
                  onChange={(v) => onChange({ n: Math.max(1, v) })}
                  min={1}
                />
              )}
            </FormField>
          </div>
        )}
      </div>

      {/* Merge strategy */}
      <FormField label="Merge strategy" required>
        {() => (
          <RadioGroup
            name="join-merge"
            value={data.mergeStrategy}
            onChange={(v) => onChange({ mergeStrategy: v })}
            options={STRATEGY_OPTIONS}
          />
        )}
      </FormField>

      {/* Current inputs (read-only) */}
      <InlinePanel data-testid="join-input-summary">
        <Stack gap="xs">
          <div className="flex items-center gap-2 text-[12px] text-text-secondary">
            Current inputs
            <Chip mono size="sm" data-testid="join-input-count">{incoming ?? '—'}</Chip>
          </div>
          <div className="text-[11px] text-neutral">
            {incoming == null
              ? 'Counted from the edges into this node once the canvas is loaded.'
              : incoming === 0
                ? 'Nothing is wired into this join yet, so it has nothing to wait for and the run will stop here.'
                : data.mode === 'n_of_m' && (data.n ?? 1) > incoming
                  ? `Waiting for ${data.n} of them, which is more than are connected — this join can never fire.`
                  : 'Counted from the edges into this node.'}
          </div>
        </Stack>
      </InlinePanel>
    </Stack>
  );
}
