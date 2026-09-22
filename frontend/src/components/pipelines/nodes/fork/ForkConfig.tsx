// frontend/src/components/pipelines/nodes/fork/ForkConfig.tsx
//
// Config panel for Fork nodes. See PIPELINES_PLAN.md §18.10.
//
// branchCount is bounded to 2..8 (type-enforced in pipeline.ts). Each
// branch label is an optional free-form string; we keep the array sized
// to branchCount so downstream consumers can index safely.
//
// Migrated off inline styles onto ui-components form composites + Tailwind
// token classes, following JoinConfig/TriggerConfig/LLMConfig/AgentConfig.

import { FormField, Input, NumberInput, Stack } from '@connorhoehn/ui-components';
import type { ForkNodeData } from '../../../../types/pipeline';

export interface ForkConfigProps {
  data: ForkNodeData;
  onChange: (patch: Partial<ForkNodeData>) => void;
}

const MIN_BRANCHES = 2;
const MAX_BRANCHES = 8;

function resizeLabels(labels: string[] | undefined, count: number): string[] {
  const src = labels ?? [];
  if (src.length === count) return src;
  if (src.length > count) return src.slice(0, count);
  return [...src, ...Array<string>(count - src.length).fill('')];
}

export default function ForkConfig({ data, onChange }: ForkConfigProps) {
  const count = Math.max(MIN_BRANCHES, Math.min(MAX_BRANCHES, data.branchCount || MIN_BRANCHES));
  const labels = resizeLabels(data.branchLabels, count);

  const setBranchCount = (n: number) => {
    const clamped = Math.max(MIN_BRANCHES, Math.min(MAX_BRANCHES, n));
    onChange({
      branchCount: clamped,
      branchLabels: resizeLabels(data.branchLabels, clamped),
    });
  };

  const setLabel = (idx: number, value: string) => {
    const next = [...labels];
    next[idx] = value;
    onChange({ branchLabels: next });
  };

  return (
    <Stack gap="md" className="px-4 py-3">
      {/* Branch count */}
      <div>
        <FormField
          label="Branch count"
          required
          hint={`Between ${MIN_BRANCHES} and ${MAX_BRANCHES} parallel branches.`}
        >
          {(wiring) => (
            <Stack gap="xs">
              <div className="flex items-center gap-2">
                <input
                  {...wiring}
                  type="range"
                  min={MIN_BRANCHES}
                  max={MAX_BRANCHES}
                  step={1}
                  value={count}
                  onChange={(e) => setBranchCount(parseInt(e.target.value, 10))}
                  className="w-full"
                />
                <span className="text-[12px] font-normal text-text-tertiary">{count}</span>
              </div>
              <NumberInput
                value={count}
                onChange={(v) => setBranchCount(v || MIN_BRANCHES)}
                min={MIN_BRANCHES}
                max={MAX_BRANCHES}
                size="sm"
              />
            </Stack>
          )}
        </FormField>
        {/* What the panel never said, and what decides whether a fork is safe:
            a failed branch does not fail the run. The executor delivers the
            failure to the nearest Join downstream and lets that Join's mode
            decide — and if there is no Join on the branch's path, in its own
            words, "the branch dies silently". A fork whose branches never
            converge will swallow their failures. */}
        <div className="mt-1 text-[11px] text-text-tertiary">
          A branch that fails does not fail the run. Its failure is handed to
          the first Join downstream, and that Join&apos;s mode decides what to do
          with it. A branch with no Join ahead of it fails silently — wire the
          branches back into a Join if a failure needs to be noticed.
        </div>
      </div>

      {/* Branch labels */}
      <div>
        <FormField label="Branch labels (optional)">
          {() => (
            <Stack gap="sm">
              {labels.map((label, idx) => (
                <div key={idx} className="flex items-center gap-2">
                  <span className="min-w-[72px] text-[12px] text-text-secondary">
                    Branch {idx}:
                  </span>
                  <Input
                    value={label}
                    onChange={(e) => setLabel(idx, e.target.value)}
                    placeholder={idx === 0 ? 'primary' : `branch-${idx}`}
                    size="sm"
                  />
                </div>
              ))}
            </Stack>
          )}
        </FormField>
      </div>
    </Stack>
  );
}
