// frontend/e2e/pipeline-agent-trace-live.spec.ts
//
// GATE: a REAL agentic run renders as a trace in the UI.
//
// The three agent-step workstreams each proved their own half — the CLI
// tool loop, the executor dispatch, the trace rendering — but the trace
// component was still driven by a fixture because no agent step had
// executed when that work landed. This closes the loop: it runs an actual
// `claude -p` agent with a tool allowlist, then asserts the browser paints
// the resulting tool call.
//
// Why this matters beyond "one more spec": ui-components' TraceTimeline was
// audited as a mock-only docs artifact — real component, real tests, zero
// consumers, hardcoded fixtures. `AgentStepOutput.toolCalls[]` is the first
// genuine trace data this project has produced, and the wiring between them
// is a duck-type on the step output (`isAgentStepOutput`). A duck-type is
// exactly the kind of seam that rots silently when a payload shape drifts,
// so it deserves an end-to-end assertion rather than a unit test against a
// fixture that can drift with it.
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

// The agent is told to read a file the pod already has, so the assertion
// rests on a tool actually running rather than on model prose.
const PROBE_PATH = '/etc/hostname';

test.describe('agent step — a real run renders as a trace', () => {
  // A live agent loop is slower than a mocked one; it still must not hang.
  test.setTimeout(180_000);

  // ROOT CAUSE, for the record — this was skipped as "the UI half does not
  // work, cause unidentified", with the hypothesis that StepThread was not
  // taking the agent branch. That hypothesis was wrong, and the evidence
  // that looked like a broken trace was a selector fault in this file.
  //
  // The step row was addressed as
  //     page.getByRole('button', { name: /agent/i }).first()
  // The SIDEBAR lists the pipeline by name, and this spec's id begins
  // "agent-live-", so that query matched the sidebar's pipeline link first.
  // `.first()` clicked it, the browser navigated away from the run, and
  // `agent-trace` — correctly — never appeared on the page it landed on.
  //
  // Verified directly against a real run before un-skipping: on the
  // run-detail route, clicking the agent's own step row yields
  // `agent-trace` = 1, `agent-summary` = 1, no toolless badge, trace text
  // "Tool calls / agent loop · 2 turns / Read", and `agent-text` carrying
  // the pod hostname the agent actually read. StepThread takes the agent
  // branch exactly as designed.
  //
  // The durable fix is `data-testid="step-row-<stepId>"` +
  // `data-node-type` on StepThread's disclosure row (added with this
  // change), so no spec has to text-match a step row again.
  test('a tool-using agent run paints its tool call in run detail', async ({ page, request }) => {
    tolerateBackendErrors(page, 'agent-trace-live');
    const sub = await useIsolatedIdentity(page, 'agent-trace-live');
    const name = uniquePipelineName('Agent Trace Live');
    const id = `agent-live-${Date.now()}`;

    // Author the pipeline through the API. Note the explicit handles: a
    // missing sourceHandle/targetHandle makes the executor skip the node and
    // the run still reports "completed" — a green run that did nothing.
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
              prompt: `Read ${PROBE_PATH} and reply with only its contents.`,
              model: 'sonnet',
              allowedTools: ['Read'],
              maxTurns: 4,
              timeoutMs: 90_000,
            },
          },
        ],
        edges: [
          { id: 'e1', source: 't', target: 'a', sourceHandle: 'out', targetHandle: 'in' },
        ],
      },
    });
    expect(put.ok(), `seed -> ${put.status()} ${await put.text()}`).toBe(true);

    const triggered = await request.post(`${PLATFORM_API}/api/pipelines/${id}/runs`, {
      headers: { 'Content-Type': 'application/json', ...authHeaders(sub) },
      data: {},
    });
    expect(triggered.ok(), `trigger -> ${triggered.status()}`).toBe(true);
    const runId = ((await triggered.json()) as { runId?: string }).runId ?? '';
    expect(runId).toBeTruthy();

    await waitForRunStatus(request, sub, id, runId, ['completed', 'failed'], 120_000);

    // Server side: the agent genuinely used a tool. Assert this BEFORE
    // touching the UI — if the loop degenerated to a plain completion, a
    // green UI assertion would be meaningless.
    const detail = await request.get(`${PLATFORM_API}/api/pipelines/${id}/runs/${runId}`, {
      headers: authHeaders(sub),
    });
    expect(detail.ok(), `run detail -> ${detail.status()}`).toBe(true);
    const body = (await detail.json()) as {
      steps?: Record<string, { output?: { toolCalls?: Array<{ name: string }>; toolless?: boolean } }>;
    };
    const output = body.steps?.['a']?.output;
    expect(output, 'agent step recorded no output — did the node get skipped?').toBeTruthy();
    expect(output?.toolless, 'agent ran with no tools; the trace would be empty').toBe(false);
    expect((output?.toolCalls ?? []).map((c) => c.name)).toContain('Read');

    // UI side: the same run, painted.
    // The step thread lives on the run-detail (replay) route — StepTree ->
    // StepThread -> AgentTraceSection. The run CARD is on the list route and
    // is not what renders the trace.
    await page.goto(`/pipelines/${id}/runs/${runId}`);

    // Step rows start collapsed; the thread (and the trace) is behind the
    // row's disclosure button.
    //
    // Address the row by its stable testid, NOT by
    // `getByRole('button', { name: /agent/i }).first()`. The sidebar lists
    // the pipeline by name, and this spec's pipeline id starts with
    // "agent-live-", so that role query matches the SIDEBAR LINK first — the
    // click navigates away from the run and the trace never appears, which
    // looks exactly like a broken trace. The step id is the node id ('a').
    await expect(page.getByTestId('pipeline-replay')).toBeVisible({ timeout: 20_000 });
    const stepRow = page.getByTestId('step-row-a');
    await expect(stepRow, 'the agent step row never rendered').toBeVisible({ timeout: 20_000 });
    // Belt and braces: prove we are opening the AGENT step, not some other
    // row that happens to sit at this position.
    await expect(stepRow).toHaveAttribute('data-node-type', 'agent');
    await stepRow.click();

    const trace = page.getByTestId('agent-trace');
    await expect(trace, 'the real agent trace did not render').toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('agent-toolcall-count')).toHaveText('1 tool call');
    // A toolless badge here would mean the UI disagrees with the server.
    await expect(page.getByTestId('agent-toolless-badge')).toHaveCount(0);
    await expect(page.getByTestId('agent-stop-reason')).toHaveText('complete');

    // The tool name must appear INSIDE the waterfall — scoping to `trace`
    // is what makes this an assertion about the span row rather than about
    // the word "Read" appearing somewhere on a large page.
    await expect(trace.getByText('Read', { exact: false }).first()).toBeVisible();
    // The root span reports the real turn count the server recorded.
    await expect(trace).toContainText(/agent loop · \d+ turns?/);

    // And the agent's actual answer is painted, not just its trace.
    await expect(page.getByTestId('agent-text')).not.toBeEmpty();
  });
});
