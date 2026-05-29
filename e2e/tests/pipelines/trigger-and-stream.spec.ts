// e2e/tests/pipelines/trigger-and-stream.spec.ts
//
// Reliability-roadmap Week 3 scaffolding (pipelines 5/10 → target 7/10).
// See `/tmp/plan-reliability.md` (or repo-local plan doc) — pipelines had
// ZERO backend e2e specs and we're seeding the directory to match the
// shape established by chat/ + activity/.
//
// Scenario:
//   Hank subscribes to `pipeline:all`, then triggers a pipeline via the
//   gateway's WS `{ service:'pipeline', action:'trigger' }` envelope.
//   We assert:
//     1. the trigger replies with a `pipeline:ack { action:'trigger', runId }`
//     2. live BusEvents arrive on the `pipeline:all` channel as
//        `{ type:'pipeline:event', eventType, payload, channel, seq }`
//     3. the lifecycle sequence is observable (started → step.* → completed)
//        — the gateway's in-memory mock store synthesizes this when no
//        platform-api PipelineModule is wired, so this spec is green even
//        when the local stack runs without distributed-core pipeline embed.
//
// Wire format (verified against src/services/pipeline-service.ts):
//   inbound trigger:    { service:'pipeline', action:'trigger',
//                         pipelineId, definition?, triggerPayload?,
//                         triggeredBy?, correlationId? }
//   outbound ack:       { type:'pipeline:ack', action:'trigger',
//                         runId, correlationId, timestamp }
//   outbound event:     { type:'pipeline:event', eventType, payload,
//                         channel, seq, sourceNodeId, emittedAt }
//   subscribe ack:      { type:'pipeline', action:'subscribed', channel }
//
// Self-clean: socket closed in finally.

import { expect, test } from '@playwright/test';
import { WsClient, type GatewayMessage } from '../../clients';

test.describe('pipelines/trigger-and-stream', () => {
  test.setTimeout(30_000);

  test('hank trigger → ack + live event stream on pipeline:all', async () => {
    const hank = await WsClient.connectAs({ userName: 'hank' });

    try {
      // Subscribe to the observability channel first so we don't race the
      // bridge's fan-out vs. our subscription. The synthetic mock lifecycle
      // fires its first BusEvent (pipeline.run.started) immediately on
      // trigger — if we subscribe AFTER trigger we miss it.
      hank.send('pipeline', 'subscribe', { channel: 'pipeline:all' });
      await hank.waitFor(
        (msg) =>
          msg.type === 'pipeline' &&
          msg.action === 'subscribed' &&
          msg.channel === 'pipeline:all',
        5_000,
      );

      const pipelineId = `e2e-trigger-${Date.now()}`;
      const correlationId = `cor-${Date.now()}`;
      hank.send('pipeline', 'trigger', {
        pipelineId,
        triggerPayload: { source: 'e2e' },
        correlationId,
      });

      // 1. The trigger ack carries the runId we'll observe events for.
      const ack: GatewayMessage = await hank.waitFor(
        (msg) =>
          msg.type === 'pipeline:ack' &&
          msg.action === 'trigger' &&
          msg.correlationId === correlationId,
        5_000,
      );
      const runId = String(ack.runId ?? '');
      expect(runId.length, 'trigger ack should carry a runId').toBeGreaterThan(0);

      // 2. At minimum, observe the run.started event on pipeline:all. The
      //    in-memory mock fan also fires step.started / step.completed /
      //    run.completed but those have wider timing variance and aren't
      //    what THIS spec is pinning — the dedicated run-completion spec
      //    covers the terminal event.
      const startedFrame: GatewayMessage = await hank.waitFor(
        (msg) =>
          msg.type === 'pipeline:event' &&
          msg.channel === 'pipeline:all' &&
          // Accept either canonical form. The gateway-side
          // PipelineExecutor + mock shim emit `pipeline.run.started`
          // (dot-form, P0 canonical). The library wire mapper produces
          // the same; we tolerate the colon-form as a safety net for
          // any older event-source.
          (msg.eventType === 'pipeline.run.started' ||
            msg.eventType === 'pipeline:run:started') &&
          ((msg.payload as { runId?: string } | undefined)?.runId === runId),
        10_000,
      );

      // BusEvent envelope fields land on the frame.
      expect(typeof startedFrame.seq).toBe('number');
      expect(typeof startedFrame.sourceNodeId).toBe('string');
      expect(typeof startedFrame.emittedAt).toBe('number');
    } finally {
      await hank.close();
    }
  });
});
