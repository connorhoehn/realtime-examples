// e2e/tests/pipelines/pipelines-dlq-redrive.spec.ts
//
// A failed pipeline run lands in the dead-letter queue as a
// `pipeline:run:retrigger` envelope; redriving it starts a NEW run of the
// same pipeline with the same trigger payload plus `redriveOf: <failed
// runId>`, and the original run learns of it as `redrivenBy`.
//
// The failing run is forced through the API: transcribing the demo recording
// `retry-demo-1` (which has no composed file) fails on its `transcribe` step
// with "no composed file to transcribe yet".
//
//   npx playwright test tests/pipelines/pipelines-dlq-redrive.spec.ts --retries=0 --workers=1
//
// Two tests:
//   1. the redrive CONTRACT, driven through POST /api/pipelines/dlq/redrive —
//      the entry leaves the queue, a run with `redriveOf` starts, the
//      original records `redrivenBy`. Green.
//   2. the same click on /pipelines/dlq. Marked `test.fail()` because the
//      inspector is currently broken against the list endpoint: it renders
//      `entry.messageId` / `entry.eventType` / `entry.failedAt` but the API
//      sends `envelope.id` / `envelope.body.type` / `failedAtMs`, so the row
//      shows an empty type and "NaNd ago", and "Redrive" POSTs `ids:[null]`
//      and gets a 400 ("Redrive failed" toast). When the inspector is fixed
//      this test will report "expected to fail but passed" — drop the
//      annotation then.
//
// Shared-state note: the DLQ is one queue for the whole dev stack, and every
// redriven `retry-demo-1` run fails again for the same reason ~15s later, so
// each test purges stale `retry-demo-1` entries first. That also makes "the
// row whose error is 'no composed file'" unambiguous — rows carry no runId.

import { expect, test } from '@playwright/test';
import { api, getRun, listDlq, listRuns, pollUntil, purgeDlq, type DlqItem } from '../../helpers/pipelines';

const PIPELINE = 'call-transcription';
const DEMO_RECORDING = 'retry-demo-1';
const ERROR_TEXT = 'no composed file';

/** Purge older demo entries, force one failing run, wait for its DLQ entry. */
async function forceFailedRun(): Promise<{ failedRunId: string; dlqId: string; entry: DlqItem }> {
  const stale = (await listDlq()).filter(
    (e) => e.envelope.body.payload.triggerPayload?.recordingId === DEMO_RECORDING,
  );
  await purgeDlq(stale.map((e) => e.envelope.id));

  const accepted = await api<{ runId: string; pipelineId: string }>(
    `/api/recordings/${DEMO_RECORDING}/transcribe`,
    { method: 'POST' },
  );
  expect(accepted.pipelineId).toBe(PIPELINE);
  const failedRunId = accepted.runId;
  expect(failedRunId).toMatch(/^[0-9a-f-]{36}$/);

  const dlqId = `run-failed:${failedRunId}`;
  const items = await pollUntil(
    `DLQ entry ${dlqId}`,
    () => listDlq(),
    (all) => all.some((e) => e.envelope.id === dlqId),
    { timeoutMs: 45_000, intervalMs: 1_500 },
  );
  const entry = items.find((e) => e.envelope.id === dlqId)!;
  expect(entry.envelope.body.type).toBe('pipeline:run:retrigger');
  expect(entry.envelope.body.payload.failedRunId).toBe(failedRunId);
  expect(entry.lastError).toMatch(/^PipelineRunFailed: \[transcribe\] .*no composed file/);
  return { failedRunId, dlqId, entry };
}

/** After a redrive: the new run points back, the original points forward, the entry is gone. */
async function expectRedriven(failedRunId: string, dlqId: string): Promise<void> {
  // The original run is the index: it records `redrivenBy` when the new run
  // starts. (Scanning `GET …/runs?limit=5` for a run with `redriveOf` does
  // NOT work — the list is truncated before it is ordered, so the newest
  // runs are routinely missing from a small page.)
  const original = await pollUntil(
    `original run ${failedRunId} records redrivenBy`,
    () => getRun(PIPELINE, failedRunId),
    (r) => Array.isArray(r.redrivenBy) && r.redrivenBy.length > 0,
    { timeoutMs: 30_000, intervalMs: 2_000 },
  );
  expect(original.status).toBe('failed');
  const newRunId = original.redrivenBy![original.redrivenBy!.length - 1];
  expect(newRunId).not.toBe(failedRunId);

  const redriven = await getRun(PIPELINE, newRunId);
  expect(redriven.redriveOf).toBe(failedRunId);
  expect(redriven.pipelineId).toBe(PIPELINE);
  expect(redriven.steps?.trigger?.output?.recordingId).toBe(DEMO_RECORDING);

  // A redriven run is a real run: it shows up in the pipeline's run list.
  const listed = await listRuns(PIPELINE);
  expect(listed.some((r) => r.runId === newRunId), 'the redriven run is not in the runs list').toBe(true);

  expect((await listDlq()).some((e) => e.envelope.id === dlqId), 'the redriven entry is still in the DLQ').toBe(false);
}

test.describe('pipelines/dlq-redrive', () => {
  test.setTimeout(120_000);

  test('a failed transcription run reaches the DLQ; redrive starts a run with redriveOf and links redrivenBy', async ({ page }) => {
    const { failedRunId, dlqId } = await forceFailedRun();

    // The inspector lists it (by error text — see the header for what the
    // row does NOT render correctly today).
    await page.goto('/pipelines/dlq?as=grace');
    const table = page.getByTestId('dlq-table');
    await expect(table).toBeVisible({ timeout: 20_000 });
    const rows = table.locator('tbody tr').filter({ hasText: ERROR_TEXT });
    await expect(rows, 'expected exactly the one row this spec produced').toHaveCount(1, { timeout: 20_000 });
    await expect(rows.first()).toContainText('PipelineRunFailed');

    // Redrive through the endpoint the button is supposed to call.
    // Response is `{ redriven: <count>, failed: [] }` — a count, not the ids
    // (the frontend's DLQRedriveResponse type says `redriven: string[]`; one
    // more place the two sides disagree).
    const result = await api<{ redriven: number; failed: unknown[] }>(
      '/api/pipelines/dlq/redrive',
      { method: 'POST', body: { ids: [dlqId], resetAttempts: true } },
    );
    expect(result.redriven).toBe(1);
    expect(result.failed).toEqual([]);

    // No "the row leaves" assertion on purpose: the redriven run fails for
    // the same reason ~10s later and lands as a NEW entry with the same
    // error text, so a "no composed file" row is back before the inspector's
    // 15s refresh — the entry's departure is asserted by id via the API.
    await expectRedriven(failedRunId, dlqId);
  });

  test('the row\'s Redrive button redrives it (inspector is mis-mapped against the list endpoint)', async ({ page }) => {
    test.fail(true, 'DLQInspector reads messageId/eventType/failedAt; the API sends envelope.id/envelope.body.type/failedAtMs → Redrive POSTs ids:[null] → 400');
    const { failedRunId, dlqId } = await forceFailedRun();

    await page.goto('/pipelines/dlq?as=grace');
    const table = page.getByTestId('dlq-table');
    await expect(table).toBeVisible({ timeout: 20_000 });
    const rows = table.locator('tbody tr').filter({ hasText: ERROR_TEXT });
    await expect(rows).toHaveCount(1, { timeout: 20_000 });
    await expect(rows.first()).toContainText('pipeline:run:retrigger');

    await rows.first().getByRole('button', { name: 'Redrive' }).click();
    await expect(page.getByText(/Redrove 1 entry/)).toBeVisible({ timeout: 15_000 });

    await expectRedriven(failedRunId, dlqId);
  });
});
