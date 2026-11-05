// frontend/src/components/pipelines/nodes/RetryPolicyEditor.tsx
//
// Hub#1289 — shared editor for the canonical `RetryPolicy` field on LLM,
// Transform, and Action nodes. Until this landed, retryPolicy was defined in
// types but had no UI surface — operators had to hand-edit JSON.
//
// Migrated off inline styles onto ui-components form composites + Tailwind
// token classes, following ActionConfig/TriggerConfig/LLMConfig (31602772,
// 4cf1d0bc). Field vocabulary (RetryPolicy in types/pipeline.ts) and every
// data-testid/behaviour are unchanged.

import {
  Checkbox,
  Chip,
  FormField,
  Inline,
  NumberInput,
  Stack,
} from '@connorhoehn/ui-components/shared';
import type { RetryPolicy } from '../../../types/pipeline';

export interface RetryPolicyEditorProps {
  value: RetryPolicy | undefined;
  onChange: (next: RetryPolicy | undefined) => void;
}

const DEFAULT_POLICY: RetryPolicy = {
  maxAttempts: 3,
  backoffMs: 1000,
  backoffMultiplier: 2,
};

function formatMs(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`;
  return `${Math.round(ms / 60_000)}m`;
}

/**
 * Compute the per-attempt delay schedule.
 *
 * Mirrors the executor's formula exactly —
 * `backoffMs * backoffMultiplier^(attempt-1)` — and, unlike this function
 * used to, does not cap it. The 30s cap cited ADR D4 and exists nowhere in
 * the code that runs: distributed-core sleeps `nextBackoffMs` as computed,
 * and platform-api never clamps it on the way through. So a policy whose
 * third wait is really 90 seconds was shown as 30, and the "this could take a
 * while" warning was computed from the capped total and under-fired to match.
 * Someone sizing a retry policy against this panel underestimated the tail by
 * however much the cap swallowed.
 */
function computeDelays(p: RetryPolicy): number[] {
  const delays: number[] = [];
  for (let attempt = 1; attempt < p.maxAttempts; attempt++) {
    delays.push(p.backoffMs * Math.pow(p.backoffMultiplier, attempt - 1));
  }
  return delays;
}

export default function RetryPolicyEditor({ value, onChange }: RetryPolicyEditorProps) {
  const enabled = value !== undefined;
  const policy = value ?? DEFAULT_POLICY;
  const delays = enabled ? computeDelays(policy) : [];
  const totalDelayMs = delays.reduce((s, n) => s + n, 0);
  const tailRiskMs = totalDelayMs > 5 * 60 * 1000;

  return (
    <Stack gap="sm" data-testid="retry-policy-editor">
      <label
        htmlFor="retry-policy-enabled"
        className="flex cursor-pointer items-center gap-2 text-[12px] font-medium text-text-primary"
      >
        <Checkbox
          id="retry-policy-enabled"
          checked={enabled}
          onChange={(checked) => onChange(checked ? DEFAULT_POLICY : undefined)}
          aria-label="Enable retries"
        />
        Retry policy
      </label>
      {!enabled && (
        <div className="text-[11px] text-neutral">No retries — failure is terminal on first attempt.</div>
      )}
      {enabled && (
        <>
          <div className="grid grid-cols-3 gap-2">
            <FormField label="Max attempts">
              {(wiring) => (
                <NumberInput
                  {...wiring}
                  size="sm"
                  min={1}
                  max={10}
                  step={1}
                  value={policy.maxAttempts}
                  onChange={(n) => {
                    const clamped = Math.max(1, Math.min(10, Math.round(n) || 1));
                    onChange({ ...policy, maxAttempts: clamped });
                  }}
                />
              )}
            </FormField>
            <FormField label="Initial backoff (ms)">
              {(wiring) => (
                <NumberInput
                  {...wiring}
                  aria-label="Initial backoff in milliseconds"
                  size="sm"
                  min={0}
                  step={100}
                  value={policy.backoffMs}
                  onChange={(n) => onChange({ ...policy, backoffMs: Math.max(0, Math.round(n) || 0) })}
                />
              )}
            </FormField>
            <FormField label="Backoff multiplier">
              {(wiring) => (
                <NumberInput
                  {...wiring}
                  size="sm"
                  min={1}
                  max={4}
                  step={0.5}
                  value={policy.backoffMultiplier}
                  onChange={(n) => onChange({ ...policy, backoffMultiplier: Math.max(1, Math.min(4, n || 1)) })}
                />
              )}
            </FormField>
          </div>
          <div className="text-[11px] text-neutral" data-testid="retry-policy-preview">
            {policy.maxAttempts === 1 ? (
              'Effectively no retry (1 attempt).'
            ) : delays.length === 0 ? (
              `Retries up to ${policy.maxAttempts}× with no delay.`
            ) : (
              <Inline gap="xs" align="center" wrap>
                <span>Retries up to {policy.maxAttempts}× with delays:</span>
                {delays.map((d, i) => (
                  <Chip key={i} size="xs" mono>
                    {formatMs(d)}
                  </Chip>
                ))}
              </Inline>
            )}
          </div>
          {/* "Retries up to N×" reads as unconditional, and it is not: the
              executor classifies the failure first and only retries a
              transient one, unless the policy opts in to retrying the
              unclassifiable too. A step that fails on bad input is not retried
              at all, whatever this number says. */}
          {policy.maxAttempts > 1 && (
            <div className="text-[11px] text-neutral">
              Only failures the executor judges transient are retried
              {policy.retryUnknown === false
                ? ' — this policy skips the ones it cannot classify.'
                : ', plus the ones it cannot classify.'}{' '}
              A step that fails on bad input is not retried at all.
            </div>
          )}
          {tailRiskMs && (
            <Chip tone="warning" size="sm" data-testid="retry-policy-tail-warning" className="w-fit">
              ⚠ Total backoff &gt;5min — long-tail latency risk on persistent failures.
            </Chip>
          )}
        </>
      )}
    </Stack>
  );
}
