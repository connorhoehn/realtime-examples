// GATE (2026-08-25 Wave A): event → pipeline trigger dispatch + REAL actions.
//
// Two silent gaps closed the same day this spec was written:
//   1. Nothing ever matched `triggerBinding.event` against live platform
//      events — pipelines bound to 'document.finalize' were decorative.
//   2. Action nodes returned {ok, simulated:true} because platform-api
//      never set actionApiBaseUrl — a "green" run wrote nothing.
//
// This spec bites on BOTH: it publishes a pipeline bound to
// 'document.finalize' whose action posts a comment, fires the event the
// way the product does (gateway activity publish → durable MQ →
// platform-api activity-consumer → dispatcher), and asserts a REAL
// comment row lands on the document, attributed to the pipeline-bot
// actor. If the dispatcher never fires, the poll times out; if actions
// are still simulated, no comment exists; if attribution regresses,
// the userId assert fails.
//
// API-only: no browser page. platform-api direct at :13001, gateway WS
// for the activity event.

import { expect, test } from '@playwright/test';
import { WsClient } from '../../clients';
import { mintDevJwt } from '../../fixtures/identity';

const PLATFORM_API = process.env.PLATFORM_API_URL ?? 'http://localhost:13001';

interface DocComment {
  commentId?: string;
  text: string;
  userId?: string;
  sectionId?: string;
}

test.describe('pipelines/event-trigger-real-actions', () => {
  test.setTimeout(90_000);

  test('doc.finalize fires a bound pipeline whose post-comment action writes a real comment', async () => {
    const { idToken } = mintDevJwt('hank', { isolated: true });
    const stamp = Date.now().toString(36);
    const pipelineId = `e2e-evt-gate-${stamp}`;
    const documentId = `e2e-evt-doc-${stamp}`;
    const marker = `wave-a retro comment ${stamp}`;
    const authed: Record<string, string> = {
      Authorization: `Bearer ${idToken}`,
      'Content-Type': 'application/json',
    };

    // 1. Author + publish a pipeline bound to document.finalize.
    const now = new Date().toISOString();
    const def = {
      id: pipelineId,
      name: 'e2e Wave A event-trigger gate',
      version: 1,
      status: 'draft',
      triggerBinding: { event: 'document.finalize' },
      nodes: [
        {
          id: 'n-trigger',
          type: 'trigger',
          position: { x: 0, y: 0 },
          data: { type: 'trigger', triggerType: 'document.finalize' },
        },
        {
          id: 'n-comment',
          type: 'action',
          position: { x: 260, y: 0 },
          data: {
            type: 'action',
            actionType: 'post-comment',
            config: { documentId, sectionId: 'general', body: marker },
          },
        },
      ],
      edges: [
        {
          id: 'e-1',
          source: 'n-trigger',
          sourceHandle: 'out',
          target: 'n-comment',
          targetHandle: 'in',
        },
      ],
      createdAt: now,
      updatedAt: now,
      createdBy: 'e2e',
    };

    const putRes = await fetch(`${PLATFORM_API}/api/pipelines/defs/${pipelineId}`, {
      method: 'PUT',
      headers: authed,
      body: JSON.stringify(def),
    });
    expect(putRes.ok, `definition PUT failed: ${putRes.status}`).toBe(true);

    const pubRes = await fetch(
      `${PLATFORM_API}/api/pipelines/defs/${pipelineId}/publish`,
      { method: 'POST', headers: authed },
    );
    expect(pubRes.ok, `definition publish failed: ${pubRes.status}`).toBe(true);

    // The dispatcher matches against the cross-user definitions CACHE, and
    // the publish route's refresh-after-write is fire-and-forget — firing
    // the event in the same tick raced it (observed: event drained before
    // the cache scan finished → no match). Confirm the repo shows
    // published, then give the local cache refresh a beat.
    await expect
      .poll(async () => {
        const r = await fetch(`${PLATFORM_API}/api/pipelines/defs/${pipelineId}`, {
          headers: { Authorization: `Bearer ${idToken}` },
        });
        if (!r.ok) return 'missing';
        return ((await r.json()) as { status?: string }).status ?? 'unknown';
      }, { timeout: 10_000 })
      .toBe('published');
    await new Promise((resolve) => setTimeout(resolve, 3_000));

    const ws = await WsClient.connectAs({ userName: 'hank' });
    try {
      // 2. Fire the event exactly like the doc-editor's Finalize button:
      //    an activity publish through the gateway (dual-published to the
      //    durable MQ side, which platform-api's activity-consumer drains).
      ws.send('activity', 'publish', {
        event: {
          eventType: 'doc.finalize',
          detail: { documentId, documentTitle: 'Wave A gate doc' },
        },
      });
      await ws.waitFor(
        (msg) =>
          msg.type === 'activity' &&
          msg.action === 'published' &&
          msg.eventType === 'doc.finalize',
        10_000,
      );

      // 3. Poll for the REAL comment. Budget covers MQ polling + the run.
      const deadline = Date.now() + 60_000;
      let found: DocComment | null = null;
      while (Date.now() < deadline && !found) {
        const r = await fetch(
          `${PLATFORM_API}/api/documents/${documentId}/comments`,
          { headers: { Authorization: `Bearer ${idToken}` } },
        );
        if (r.ok) {
          const body = (await r.json()) as { comments?: DocComment[] };
          found = (body.comments ?? []).find((c) => c.text === marker) ?? null;
        }
        if (!found) await new Promise((resolve) => setTimeout(resolve, 1500));
      }

      expect(
        found,
        'pipeline post-comment never landed on the document — event dispatch ' +
          'or real-action wiring is broken (was: {ok, simulated:true} no-op)',
      ).toBeTruthy();
      // Attribution: the action runs as the pipeline-bot service actor,
      // NOT as the user who finalized the doc.
      expect(found!.userId).toBe('pipeline-bot');
      expect(found!.sectionId).toBe('general');
    } finally {
      await ws.close();
      // Self-clean: remove the definition so repeated runs don't pile up
      // published event-bound pipelines (each future doc.finalize would
      // fire them all).
      await fetch(`${PLATFORM_API}/api/pipelines/defs/${pipelineId}`, {
        method: 'DELETE',
        headers: authed,
      }).catch(() => {});
    }
  });

  // The OTHER Wave A stub: the schedule evaluator matched cron expressions
  // and elected a leader for years of phases but its trigger was
  // `log.info('scheduler firing')`. This pins that a published `* * * * *`
  // pipeline actually produces a run whose action writes a real comment.
  // Slow by nature (cron-minute granularity + 60s poll): worst case ~2min.
  test('schedule trigger fires a real run on its cron minute', async () => {
    test.setTimeout(210_000);
    const { idToken } = mintDevJwt('hank', { isolated: true });
    const stamp = Date.now().toString(36);
    const pipelineId = `e2e-cron-gate-${stamp}`;
    const documentId = `e2e-cron-doc-${stamp}`;
    const marker = `cron fired ${stamp}`;
    const authed: Record<string, string> = {
      Authorization: `Bearer ${idToken}`,
      'Content-Type': 'application/json',
    };

    const now = new Date().toISOString();
    const def = {
      id: pipelineId,
      name: 'e2e Wave A schedule gate',
      version: 1,
      status: 'draft',
      triggerBinding: { event: 'schedule', schedule: '* * * * *' },
      nodes: [
        {
          id: 'n-trigger',
          type: 'trigger',
          position: { x: 0, y: 0 },
          data: { type: 'trigger', triggerType: 'schedule' },
        },
        {
          id: 'n-comment',
          type: 'action',
          position: { x: 260, y: 0 },
          data: {
            type: 'action',
            actionType: 'post-comment',
            config: { documentId, sectionId: 'general', body: marker },
          },
        },
      ],
      edges: [
        {
          id: 'e-1',
          source: 'n-trigger',
          sourceHandle: 'out',
          target: 'n-comment',
          targetHandle: 'in',
        },
      ],
      createdAt: now,
      updatedAt: now,
      createdBy: 'e2e',
    };

    const putRes = await fetch(`${PLATFORM_API}/api/pipelines/defs/${pipelineId}`, {
      method: 'PUT',
      headers: authed,
      body: JSON.stringify(def),
    });
    expect(putRes.ok, `definition PUT failed: ${putRes.status}`).toBe(true);
    const pubRes = await fetch(
      `${PLATFORM_API}/api/pipelines/defs/${pipelineId}/publish`,
      { method: 'POST', headers: authed },
    );
    expect(pubRes.ok, `definition publish failed: ${pubRes.status}`).toBe(true);

    try {
      const deadline = Date.now() + 180_000;
      let found: DocComment | null = null;
      while (Date.now() < deadline && !found) {
        const r = await fetch(
          `${PLATFORM_API}/api/documents/${documentId}/comments`,
          { headers: { Authorization: `Bearer ${idToken}` } },
        );
        if (r.ok) {
          const body = (await r.json()) as { comments?: DocComment[] };
          found = (body.comments ?? []).find((c) => c.text === marker) ?? null;
        }
        if (!found) await new Promise((resolve) => setTimeout(resolve, 3000));
      }
      expect(
        found,
        'cron pipeline never produced a real comment — the scheduler trigger ' +
          'is back to being a log-only stub, or real actions regressed',
      ).toBeTruthy();
      expect(found!.userId).toBe('pipeline-bot');
    } finally {
      // CRITICAL self-clean: an orphaned published * * * * * pipeline would
      // post a comment every minute forever.
      const delRes = await fetch(`${PLATFORM_API}/api/pipelines/defs/${pipelineId}`, {
        method: 'DELETE',
        headers: authed,
      }).catch(() => null);
      expect(delRes?.ok, 'cron pipeline cleanup DELETE must succeed').toBe(true);
    }
  });
});
