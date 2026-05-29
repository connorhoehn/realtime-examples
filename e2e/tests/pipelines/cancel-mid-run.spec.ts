// e2e/tests/pipelines/cancel-mid-run.spec.ts
//
// Reliability-roadmap Week 3 scaffolding (pipelines 5/10 → target 7/10).
// Sibling of trigger-and-stream.spec.ts — exercises the cancel half of
// the pipeline lifecycle so the bridge's `pipeline.run.cancelled` fan-out
// path is pinned by an e2e.
//
// Scenario:
//   Hank subscribes to `pipeline:all`, triggers a run, then sends a
//   `cancel` envelope referencing the freshly-issued runId. We assert:
//     1. the cancel replies with a `pipeline:ack { action:'cancel', runId }`
//     2. a structured `pipeline.run.cancelled` BusEvent arrives on
//        `pipeline:all`, carrying the runId in its payload.
//
// Notes on the mock vs. real-module split:
//   - With no platform-api PipelineModule wired, PipelineService.handleCancel
//     synthesizes the cancelled event onto the local event source via the
//     "Phase 1 dev fallback" branch. The bridge fans it out — same wire
//     shape as the real cancel path. See pipeline-service.ts handleCancel.
//   - With a PipelineModule wired, the cancelHandler invokes
//     PipelineModule.deleteResource(runId) and the embedded executor emits
//     the cancelled event upstream. Same wire frame downstream — this spec
//     is mode-agnostic.
//
// Self-clean: socket closed in finally.

import { expect, test } from '@playwright/test';
import { WsClient, type GatewayMessage } from '../../clients';

test.describe('pipelines/cancel-mid-run', () => {
  test.setTimeout(30_000);

  test('trigger → cancel mid-run → pipeline.run.cancelled on pipeline:all', async () => {
    const hank = await WsClient.connectAs({ userName: 'hank' });

    try {
      hank.send('pipeline', 'subscribe', { channel: 'pipeline:all' });
      await hank.waitFor(
        (msg) =>
          msg.type === 'pipeline' &&
          msg.action === 'subscribed' &&
          msg.channel === 'pipeline:all',
        5_000,
      );

      const pipelineId = `e2e-cancel-${Date.now()}`;
      const triggerCorrId = `cor-trig-${Date.now()}`;
      hank.send('pipeline', 'trigger', {
        pipelineId,
        triggerPayload: { source: 'e2e-cancel' },
        correlationId: triggerCorrId,
      });

      const triggerAck: GatewayMessage = await hank.waitFor(
        (msg) =>
          msg.type === 'pipeline:ack' &&
          msg.action === 'trigger' &&
          msg.correlationId === triggerCorrId,
        5_000,
      );
      const runId = String(triggerAck.runId ?? '');
      expect(runId.length, 'trigger ack should carry runId').toBeGreaterThan(0);

      // Issue the cancel. We deliberately do NOT wait for any
      // intermediate step.* events first — the WHOLE POINT of this
      // spec is "mid-run cancel", so we want the cancel to race the
      // synthetic lifecycle. The mock store may have already emitted
      // some step.* events by the time the cancel lands; that's fine,
      // we only assert on the cancelled BusEvent.
      const cancelCorrId = `cor-cancel-${Date.now()}`;
      hank.send('pipeline', 'cancel', { runId, correlationId: cancelCorrId });

      // 1. Structured cancel ack frame from the gateway.
      const cancelAck: GatewayMessage = await hank.waitFor(
        (msg) =>
          msg.type === 'pipeline:ack' &&
          msg.action === 'cancel' &&
          msg.correlationId === cancelCorrId,
        5_000,
      );
      expect(cancelAck.runId).toBe(runId);

      // 2. The cancelled BusEvent fans out over pipeline:all. Accept
      //    either canonical dot-form (`pipeline.run.cancelled`) or
      //    colon-form (`pipeline:run:cancelled`) for forward-compat.
      const cancelledFrame: GatewayMessage = await hank.waitFor(
        (msg) =>
          msg.type === 'pipeline:event' &&
          msg.channel === 'pipeline:all' &&
          (msg.eventType === 'pipeline.run.cancelled' ||
            msg.eventType === 'pipeline:run:cancelled') &&
          ((msg.payload as { runId?: string } | undefined)?.runId === runId),
        10_000,
      );

      expect(cancelledFrame.payload).toBeTruthy();
      expect(typeof cancelledFrame.seq).toBe('number');
    } finally {
      await hank.close();
    }
  });
});
