// e2e/tests/pipelines/run-completion-emits-event.spec.ts
//
// Reliability-roadmap Week 3 scaffolding (pipelines 5/10 → target 7/10).
// Pins the terminal `pipeline.run.completed` event — the load-bearing
// signal that EventStreamContext + usePipelineRuns rely on to flip a
// run's status to "completed" client-side.
//
// Scenario:
//   Hank subscribes to `pipeline:all`, triggers a run, then waits for
//   the lifecycle to play out to `pipeline.run.completed`. We assert:
//     1. the trigger ack carries a runId
//     2. the terminal `pipeline.run.completed` BusEvent arrives,
//        carrying the runId in payload + a numeric `seq` greater than
//        the run.started event's seq (lifecycle ordering invariant).
//
// Mock-mode caveat:
//   When no platform-api PipelineModule is wired, the gateway's
//   in-memory mock store synthesizes the lifecycle on a short timer
//   (~100ms total — see _mockTrigger in pipeline-service.ts). The spec's
//   10s waitFor budget is sized for both that path AND the real
//   embedded-PipelineModule path (where execution latency depends on
//   the pipeline definition; we trigger with no definition so the
//   minimal default exercises the fast path).
//
// Self-clean: socket closed in finally.

import { expect, test } from '@playwright/test';
import { WsClient, type GatewayMessage } from '../../clients';

test.describe('pipelines/run-completion-emits-event', () => {
  test.setTimeout(30_000);

  test('trigger → pipeline.run.completed BusEvent arrives on pipeline:all', async () => {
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

      const pipelineId = `e2e-completion-${Date.now()}`;
      const correlationId = `cor-${Date.now()}`;
      hank.send('pipeline', 'trigger', {
        pipelineId,
        triggerPayload: { source: 'e2e-completion' },
        correlationId,
      });

      const ack: GatewayMessage = await hank.waitFor(
        (msg) =>
          msg.type === 'pipeline:ack' &&
          msg.action === 'trigger' &&
          msg.correlationId === correlationId,
        5_000,
      );
      const runId = String(ack.runId ?? '');
      expect(runId.length, 'trigger ack should carry runId').toBeGreaterThan(0);

      // Capture run.started so we can pin the seq ordering invariant.
      const startedFrame: GatewayMessage = await hank.waitFor(
        (msg) =>
          msg.type === 'pipeline:event' &&
          msg.channel === 'pipeline:all' &&
          (msg.eventType === 'pipeline.run.started' ||
            msg.eventType === 'pipeline:run:started') &&
          ((msg.payload as { runId?: string } | undefined)?.runId === runId),
        10_000,
      );

      // Terminal completed event. Same accept-both shape as the other specs.
      const completedFrame: GatewayMessage = await hank.waitFor(
        (msg) =>
          msg.type === 'pipeline:event' &&
          msg.channel === 'pipeline:all' &&
          (msg.eventType === 'pipeline.run.completed' ||
            msg.eventType === 'pipeline:run:completed') &&
          ((msg.payload as { runId?: string } | undefined)?.runId === runId),
        10_000,
      );

      expect(completedFrame.payload).toBeTruthy();
      // Ordering invariant — terminal event always arrives AFTER started
      // and therefore carries a strictly greater seq. This catches
      // out-of-order replays + would surface a regression where the
      // mock store reset seq numbering on the terminal event.
      const startedSeq = Number(startedFrame.seq ?? 0);
      const completedSeq = Number(completedFrame.seq ?? 0);
      expect(completedSeq).toBeGreaterThan(startedSeq);
    } finally {
      await hank.close();
    }
  });
});
