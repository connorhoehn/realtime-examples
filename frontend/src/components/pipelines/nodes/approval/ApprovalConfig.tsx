// frontend/src/components/pipelines/nodes/approval/ApprovalConfig.tsx
//
// Config panel for Approval nodes. See PIPELINES_PLAN.md §18.10.
//
// Approvers are stored on the node as `{ type, value }` records. The
// UserPicker (shared) returns plain user ids; we project to and from
// the approver shape so Phase 1 only surfaces "user" approvers. Role
// approvers are editable via the chip list (the picker will grow
// role support in a later phase).

import { useState } from 'react';
import { Chip, FormField, Input, RadioGroup, Select, Stack, Inline, Textarea } from '@connorhoehn/ui-components';
import type { ApprovalNodeData, Approver, ApprovalTimeoutAction } from '../../../../types/pipeline';
import UserPicker from '../../../shared/UserPicker';

export interface ApprovalConfigProps {
  data: ApprovalNodeData;
  onChange: (patch: Partial<ApprovalNodeData>) => void;
}

type TimeUnit = 'seconds' | 'minutes' | 'hours';
const UNIT_MS: Record<TimeUnit, number> = {
  seconds: 1000,
  minutes: 60_000,
  hours:   3_600_000,
};

const UNIT_OPTIONS: Array<{ value: TimeUnit; label: string }> = [
  { value: 'seconds', label: 'seconds' },
  { value: 'minutes', label: 'minutes' },
  { value: 'hours',   label: 'hours' },
];

const TIMEOUT_ACTION_OPTIONS: Array<{ value: 'reject' | 'approve'; label: string }> = [
  { value: 'reject',  label: 'Reject' },
  { value: 'approve', label: 'Approve' },
];

// Pick the coarsest unit that divides the ms value evenly so edit-roundtrips
// are stable when the user hasn't touched the unit picker.
function inferUnit(ms: number | undefined): TimeUnit {
  if (!ms || ms <= 0) return 'minutes';
  if (ms % UNIT_MS.hours   === 0) return 'hours';
  if (ms % UNIT_MS.minutes === 0) return 'minutes';
  return 'seconds';
}

export default function ApprovalConfig({ data, onChange }: ApprovalConfigProps) {
  const approvers = data.approvers ?? [];
  const approversMissing = approvers.length === 0;

  // Unit is UI-only state — the stored value is always ms.
  const [unit, setUnit] = useState<TimeUnit>(() => inferUnit(data.timeoutMs));
  const unitValue = data.timeoutMs !== undefined
    ? Math.round(data.timeoutMs / UNIT_MS[unit])
    : '';

  const userApproverIds = approvers.filter(a => a.type === 'user').map(a => a.value);

  const setUserApprovers = (ids: string[]) => {
    // Preserve any role approvers the user added separately.
    const roles = approvers.filter(a => a.type === 'role');
    const users: Approver[] = ids.map(id => ({ type: 'user', value: id }));
    const next = [...users, ...roles];
    onChange({
      approvers: next,
      // Clamp requiredCount so it never exceeds approvers.length (min 1).
      requiredCount: Math.max(1, Math.min(data.requiredCount || 1, next.length || 1)),
    });
  };

  const removeApprover = (idx: number) => {
    const next = approvers.filter((_, i) => i !== idx);
    onChange({
      approvers: next,
      requiredCount: Math.max(1, Math.min(data.requiredCount || 1, next.length || 1)),
    });
  };

  const setTimeoutValue = (v: string) => {
    if (v === '') {
      onChange({ timeoutMs: undefined });
      return;
    }
    const n = Math.max(0, parseInt(v, 10) || 0);
    onChange({ timeoutMs: n * UNIT_MS[unit] });
  };

  const setTimeoutUnit = (nextUnit: TimeUnit) => {
    setUnit(nextUnit);
    // Reinterpret the displayed number in the new unit so the user sees
    // "24 hours" stay as "24" when they flip the picker.
    if (typeof unitValue === 'number' && !Number.isNaN(unitValue)) {
      onChange({ timeoutMs: unitValue * UNIT_MS[nextUnit] });
    }
  };

  const requiredCountMax = Math.max(1, approvers.length);

  return (
    <Stack gap="md" className="px-4 py-3">
      {/* Approvers */}
      <FormField
        label="Approvers"
        required
        error={approversMissing ? 'At least one approver is required.' : undefined}
        hint={approversMissing ? undefined : 'Who can approve this step.'}
      >
        {() => (
          <Stack gap="sm">
            <UserPicker
              value={userApproverIds}
              onChange={setUserApprovers}
              placeholder="Add approver…"
            />
            {approvers.length > 0 && (
              <Inline gap="xs" wrap>
                {approvers.map((a, idx) => (
                  <Chip
                    key={`${a.type}:${a.value}:${idx}`}
                    tone={a.type === 'role' ? 'warning' : 'info'}
                    className="gap-1"
                  >
                    <span>{a.type === 'role' ? '🎖' : '👤'} {a.value}</span>
                    {/*
                      Not <Button> — the pinned ui-components build (2.349.0)
                      gives every Button variant a border + fixed padding
                      (no borderless "link" variant yet), which is too boxy
                      for a 12px glyph inside a pill. IconButton's smallest
                      size is a 24px square, also too large. Plain button
                      with token classes, matching the pre-migration inline
                      style 1:1.
                    */}
                    <button
                      type="button"
                      onClick={() => removeApprover(idx)}
                      aria-label={`Remove ${a.value}`}
                      className="ml-0.5 cursor-pointer border-none bg-transparent p-0 font-inherit text-xs leading-none text-inherit"
                    >
                      ×
                    </button>
                  </Chip>
                ))}
              </Inline>
            )}
          </Stack>
        )}
      </FormField>

      {/* Required count. The count governs APPROVALS only, and the asymmetry
          is the thing worth knowing: the executor decides the gate on the
          first reject without waiting for the rest, routes down `rejected`,
          and records a run-level rejection so the run settles rejected
          rather than completed. "How many approvers must say yes" was true
          and left the reader to assume the mirror image, which is not how
          it works. */}
      <FormField
        label="Required count"
        required
        hint="How many approvers must say yes. One rejection decides it either way: the run takes the Rejected branch immediately, without waiting for the others, and finishes as rejected rather than completed."
      >
        {(wiring) => (
          <Inline gap="sm" align="center">
            <Input
              {...wiring}
              type="number"
              min={1}
              max={requiredCountMax}
              className="w-24"
              value={data.requiredCount || 1}
              onChange={(e) => {
                const n = parseInt(e.target.value, 10);
                const clamped = Math.max(1, Math.min(requiredCountMax, Number.isNaN(n) ? 1 : n));
                onChange({ requiredCount: clamped });
              }}
            />
            <span className="text-[12px] font-normal text-text-tertiary">
              {data.requiredCount || 1} of {requiredCountMax}
            </span>
          </Inline>
        )}
      </FormField>

      {/* Timeout */}
      <div>
        <FormField label="Timeout" hint="Leave blank for no timeout.">
          {(wiring) => (
            <Inline gap="sm" align="center">
              <Input
                {...wiring}
                type="number"
                min={0}
                className="w-24 flex-none"
                value={unitValue}
                onChange={(e) => setTimeoutValue(e.target.value)}
                placeholder="24"
              />
              <Select
                value={unit}
                onChange={(e) => setTimeoutUnit(e.target.value as TimeUnit)}
                options={UNIT_OPTIONS}
                className="w-32 flex-none"
              />
            </Inline>
          )}
        </FormField>

        {data.timeoutMs !== undefined && data.timeoutMs > 0 && (
          <div className="mt-2">
            {/*
              Not a SectionLabel — that composite is always uppercase with
              wide tracking, and this caption sits inline with sentence-case
              labels throughout the rest of this panel. Styled to match
              FormField's own label instead of introducing a visual outlier.
            */}
            <div className="text-[12px] font-medium text-text-primary">If timeout</div>
            <div className="mt-1">
              <RadioGroup
                name="approval-timeout-action"
                value={(data.timeoutAction ?? 'reject') as 'reject' | 'approve'}
                onChange={(v: 'reject' | 'approve') => onChange({ timeoutAction: v as ApprovalTimeoutAction })}
                orientation="horizontal"
                options={TIMEOUT_ACTION_OPTIONS}
              />
            </div>
          </div>
        )}
      </div>

      {/* Message */}
      <FormField label="Message for approver (optional)" hint="Shown to the approver when the request is sent.">
        {(wiring) => (
          <Textarea
            {...wiring}
            rows={4}
            value={data.message ?? ''}
            onChange={(e) => onChange({ message: e.target.value || undefined })}
            placeholder="Please review the summary before it's posted to the document."
          />
        )}
      </FormField>
    </Stack>
  );
}
