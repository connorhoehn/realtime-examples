// frontend/e2e/pipeline-agent-tool-stream.spec.ts
//
// GATE: the agent trace is LIVE — tool calls appear in the run view WHILE
// the run is executing, not only after completion.
//
// The pipe under test, end to end:
//   platform-api AgentStepHandler emits `pipeline:step:agent:tool` on the
//   executor EventBus → DC EventBus publishes to Redis
//   (dcore:topic:pipeline.events.*) → gateway pipeline-relay →
//   PipelineBridge (colon→dot canonicalisation, per-run WS channel) →
//   frontend WebSocketEventAdapter → PipelineRunsContext reducer
//   (step.agentLive) → StepThread live branch → AgentTraceSection.
//
// TIMING. This is inherently a race against the agent finishing. The spec
// widens the window honestly instead of cheating:
//   - the prompt forces FOUR sequential Reads plus a summary (each tool
//     round-trip includes model thinking, so the step runs ~10s+; a single
//     read completes in ~4s which is too tight to catch reliably);
//   - the run-detail page is opened and the step row expanded BEFORE any
//     tool has fired, so the live section is already mounted and painting
//     as events arrive;
//   - the mid-run proof is the coexistence of a tool span INSIDE
//     `agent-trace` with the `agent-live-badge` — that badge renders ONLY
//     while the step has no persisted output and status === 'running', so
//     seeing both at once cannot be produced by an after-the-fact render.
//
// If the emission is broken (handler stops emitting) the live badge shows
// "No tool calls yet" until completion flips the view — the coexistence
// assertion times out and the spec FAILS. If the reducer/adapter mapping is
// broken the same happens. Verified by breaking each on purpose during
// development — see the PR notes.
//
// Requires the pod's Claude Code credentials to be live. If this fails with
// a login error rather than an assertion, run:
//   tilt trigger claude-creds-extract        (from the repo root)

import { expect, test } from '@playwright/test';
import {
  PLATFORM_API,
  authHeaders,
  tolerateBackendErrors,
  uniquePipelineName,
  useIsolatedIdentity,
  waitForRunStatus,
} from './helpers/pipelines';

// Files every pod has. Four reads = four tool spans = a wide live window.
const PROBE_PATHS = ['/etc/hostname', '/etc/os-release', '/etc/hosts', '/etc/resolv.conf'];

test.describe('agent step — tool calls stream into the trace MID-RUN', () => {
  test.setTimeout(240_000);

  test('a running agent paints tool calls before the run completes, and the persisted view agrees', async ({ page, request }) => {
    tolerateBackendErrors(page, 'agent-tool-stream');
    const sub = await useIsolatedIdentity(page, 'agent-tool-stream');
    const name = uniquePipelineName('Agent Tool Stream');
    const id = `agent-stream-${Date.now()}`;

    const put = await request.put(`${PLATFORM_API}/api/pipelines/defs/${id}`, {
      headers: { 'Content-Type': 'application/json', ...authHeaders(sub) },
      data: {
        id,
        name,
        version: 1,
        nodes: [
          {
            id: 't',
            type: 'trigger',
            position: { x: 0, y: 0 },
            data: { type: 'trigger', triggerType: 'manual' },
          },
          {
            id: 'a',
            type: 'agent',
            position: { x: 220, y: 0 },
            data: {
              type: 'agent',
              prompt:
                `Read these files ONE AT A TIME, in order, with a separate Read call each: ` +
                `${PROBE_PATHS.join(', ')}. After reading all of them, reply with a one-line ` +
                `summary of each file.`,
              model: 'sonnet',
              // Bash does NOT work in the pod ("no suitable shell") — Read only.
              allowedTools: ['Read'],
              maxTurns: 12,
              timeoutMs: 150_000,
            },
          },
        ],
        edges: [
          { id: 'e1', source: 't', target: 'a', sourceHandle: 'out', targetHandle: 'in' },
        ],
      },
    });
    expect(put.ok(), `seed -> ${put.status()} ${await put.text()}`).toBe(true);

    // Open the (empty) run-detail surface only AFTER triggering — we need
    // the runId for the route. Trigger first, navigate fast: the agent step
    // spends its first seconds thinking before the first Read, which is the
    // slack this navigation rides on.
    const triggered = await request.post(`${PLATFORM_API}/api/pipelines/${id}/runs`, {
      headers: { 'Content-Type': 'application/json', ...authHeaders(sub) },
      data: {},
    });
    expect(triggered.ok(), `trigger -> ${triggered.status()}`).toBe(true);
    const runId = ((await triggered.json()) as { runId?: string }).runId ?? '';
    expect(runId).toBeTruthy();

    await page.goto(`/pipelines/${id}/runs/${runId}`);
    await expect(page.getByTestId('pipeline-replay')).toBeVisible({ timeout: 20_000 });

    // Expand the agent step row as soon as it exists so the live section is
    // mounted while events stream. Address it by testid, never by role/name
    // (a name query here once matched the SIDEBAR pipeline link, navigated
    // away, and produced a false "trace is broken" diagnosis).
    const stepRow = page.getByTestId('step-row-a');
    await expect(stepRow, 'the agent step row never rendered').toBeVisible({ timeout: 30_000 });
    await expect(stepRow).toHaveAttribute('data-node-type', 'agent');
    await stepRow.click();

    const trace = page.getByTestId('agent-trace');
    await expect(trace).toBeVisible({ timeout: 15_000 });

    // ── THE MID-RUN ASSERTION ──────────────────────────────────────────
    // A tool span must appear INSIDE the trace while the live badge is
    // still up. `agent-live-badge` renders only when the step has no
    // persisted output and status === 'running', so this coexistence is
    // impossible to satisfy from a completed run's persisted render.
    const liveBadge = page.getByTestId('agent-live-badge');
    await expect(liveBadge, 'live badge never appeared — is the step already complete?').toBeVisible({
      timeout: 30_000,
    });
    await expect
      .poll(
        async () => {
          const badgeUp = await liveBadge.isVisible();
          const readSpan = await trace.getByText('Read', { exact: false }).count();
          return badgeUp && readSpan > 0 ? 'live-tool-visible' : `badge=${badgeUp} spans=${readSpan}`;
        },
        {
          message:
            'no tool call became visible in the trace while the run was still live — the timeline is not streaming',
          timeout: 90_000,
          intervals: [200],
        },
      )
      .toBe('live-tool-visible');

    // Snapshot what streamed, for the agreement check below.
    const liveCallCountText = await page.getByTestId('agent-toolcall-count').textContent();
    const liveCalls = Number((liveCallCountText ?? '').match(/(\d+)/)?.[1] ?? '0');
    expect(liveCalls).toBeGreaterThanOrEqual(1);

    // Belt and braces: the server, asked right now, still says running OR
    // just finished — but the coexistence proof above already happened.
    // (No assertion here on purpose; a fast finish after the proof is fine.)

    // ── COMPLETION: persisted view takes over and AGREES ───────────────
    await waitForRunStatus(request, sub, id, runId, ['completed', 'failed'], 180_000);

    const detail = await request.get(`${PLATFORM_API}/api/pipelines/${id}/runs/${runId}`, {
      headers: authHeaders(sub),
    });
    expect(detail.ok(), `run detail -> ${detail.status()}`).toBe(true);
    const body = (await detail.json()) as {
      status?: string;
      steps?: Record<string, { output?: { toolCalls?: Array<{ name: string; ok: boolean }>; toolless?: boolean } }>;
    };
    const output = body.steps?.['a']?.output;
    expect(output, 'agent step recorded no output').toBeTruthy();
    expect(output?.toolless).toBe(false);
    const persistedCalls = output?.toolCalls ?? [];
    // Every probe file was read — the persisted trace has at least as many
    // calls as files, and every one is a Read.
    expect(persistedCalls.length).toBeGreaterThanOrEqual(PROBE_PATHS.length);
    for (const c of persistedCalls) expect(c.name).toBe('Read');
    // What streamed can never exceed what persisted (callIndex-correlated).
    expect(liveCalls).toBeLessThanOrEqual(persistedCalls.length);

    // The UI flips to the persisted render: live badge gone, stop reason up,
    // and the call count agrees with the server.
    await expect(liveBadge).toHaveCount(0, { timeout: 30_000 });
    await expect(page.getByTestId('agent-stop-reason')).toHaveText('complete', { timeout: 15_000 });
    await expect(page.getByTestId('agent-toolcall-count')).toHaveText(
      `${persistedCalls.length} tool call${persistedCalls.length === 1 ? '' : 's'}`,
    );
    await expect(trace.getByText('Read', { exact: false }).first()).toBeVisible();
  });
});
