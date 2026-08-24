import { execSync } from 'node:child_process';
import { test, expect } from '@playwright/test';
import { authHeaders, PLATFORM_API } from './helpers/pipelines';

// ----------------------------------------------------------------------------
// THE MONEY GATE — durable pipeline execution across pod death (DC-25).
//
// 1. Trigger a long multi-step pipeline (trigger + 60 transform nodes; each
//    transform sleeps ~50-300ms in the real executor, so the run takes ~8s).
// 2. Once ≥4 steps have completed, `kubectl delete pod --grace-period=0
//    --force` the platform-api pod. Force-kill is deliberate: a graceful
//    SIGTERM lets the module CANCEL in-flight runs on shutdown (persisted as
//    `cancelled`), which is the orderly-stop path, not the crash this gate
//    exists to prove. The pod dies with ~55 steps unexecuted — completing
//    before death is not physically possible.
// 3. The replacement pod's bootstrap marks the run interrupted, claims it
//    (conditional DDB write), and RESUMES it from the persisted checkpoint.
// 4. Assert: the SAME runId reaches `completed`; EVERY step is present and
//    completed in the served record; and — the durable part — steps that
//    completed before the kill keep their ORIGINAL completedAt timestamps
//    (re-execution would overwrite them, and duplicate executions would
//    surface as `:2`-suffixed step keys in the persisted summary).
//
// Anti-green-lie measures (this codebase has produced green runs that
// executed nothing): the run status is never trusted alone — every step
// record is asserted; the wall-clock spread between the earliest and latest
// step completion must exceed the pod-respawn outage (~15s), which an
// uninterrupted ~8s run cannot produce; and the frontier's at-least-once
// window is bounded (≤2 re-executed steps), not waved through.
//
// Purely API-driven: the definition is passed inline to the trigger route,
// so no editor UI is involved and the spec talks to the same platform-api
// the frontend uses. kubectl must point at the Tilt cluster (namespace
// realtime-examples) — the spec skips cleanly when it cannot.
// ----------------------------------------------------------------------------

const NAMESPACE = 'realtime-examples';
const POD_GREP = 'platform-api';
const CHAIN_LENGTH = 60;

function sh(cmd: string): string {
  return execSync(cmd, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function platformApiPods(): string[] {
  return sh(`kubectl get pods -n ${NAMESPACE} -o name`)
    .split('\n')
    .map((l) => l.replace('pod/', '').trim())
    .filter((n) => n.includes(POD_GREP));
}

function buildDefinition(pipelineId: string) {
  const now = new Date().toISOString();
  const nodes: Array<Record<string, unknown>> = [
    { id: 'trigger', type: 'trigger', position: { x: 0, y: 0 }, data: { type: 'trigger', triggerType: 'manual' } },
  ];
  const edges: Array<Record<string, unknown>> = [];
  let prev = 'trigger';
  for (let i = 1; i <= CHAIN_LENGTH; i++) {
    const id = `t${i}`;
    nodes.push({
      id,
      type: 'transform',
      position: { x: i * 100, y: 0 },
      data: { type: 'transform', transformType: 'javascript', expression: `return { step: ${i} };` },
    });
    edges.push({ id: `e-${prev}-${id}`, source: prev, sourceHandle: 'out', target: id, targetHandle: 'in' });
    prev = id;
  }
  return {
    id: pipelineId,
    name: 'E2E Durable Resume',
    description: 'kill-pod resume gate',
    version: 1,
    status: 'published',
    publishedVersion: 1,
    nodes,
    edges,
    createdAt: now,
    updatedAt: now,
    createdBy: 'e2e',
  };
}

type StepRecord = { status?: string; completedAt?: string };
type RunDetail = { status?: string; steps?: Record<string, StepRecord> } & Record<string, unknown>;

async function fetchRun(
  request: import('@playwright/test').APIRequestContext,
  sub: string,
  pipelineId: string,
  runId: string,
): Promise<RunDetail | null> {
  try {
    const res = await request.get(`${PLATFORM_API}/api/pipelines/${pipelineId}/runs/${runId}`, {
      headers: authHeaders(sub),
      timeout: 5_000,
    });
    if (res.status() !== 200) return null;
    return (await res.json()) as RunDetail;
  } catch {
    return null; // pod is down — expected mid-test
  }
}

function completedSteps(run: RunDetail | null): Array<[string, StepRecord]> {
  return Object.entries(run?.steps ?? {}).filter(([, s]) => s?.status === 'completed');
}

test.describe('Pipeline durable execution across pod death', () => {
  test('a force-killed pod\'s in-flight run resumes on the replacement and completes under the same runId', async ({
    request,
  }) => {
    test.setTimeout(360_000);

    // kubectl / cluster preflight — skip (not fail) when no cluster is wired.
    let podsBefore: string[];
    try {
      podsBefore = platformApiPods();
    } catch {
      test.skip(true, `kubectl cannot reach the ${NAMESPACE} namespace`);
      return;
    }
    test.skip(podsBefore.length === 0, 'no platform-api pod running');

    const sub = `e2e-durable-resume-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    const pipelineId = `e2e-durable-${Date.now().toString(36)}`;
    const definition = buildDefinition(pipelineId);

    // 1. Trigger with the inline definition.
    const triggerRes = await request.post(`${PLATFORM_API}/api/pipelines/${pipelineId}/runs`, {
      headers: { ...authHeaders(sub), 'Content-Type': 'application/json' },
      data: { definition, triggerPayload: { seed: 'durable' } },
    });
    expect([200, 202], await triggerRes.text().catch(() => '')).toContain(triggerRes.status());
    const { runId } = (await triggerRes.json()) as { runId: string };
    expect(runId).toBeTruthy();

    // 2. Wait until the run is demonstrably mid-flight (≥4 completed steps,
    //    ~55 still to go), then snapshot the completed steps' timestamps.
    let preKill: RunDetail | null = null;
    await expect
      .poll(
        async () => {
          preKill = await fetchRun(request, sub, pipelineId, runId);
          return completedSteps(preKill).length;
        },
        { timeout: 60_000, intervals: [200] },
      )
      .toBeGreaterThanOrEqual(4);
    expect(preKill!.status).toBe('running');
    const preKillCompleted = new Map(
      completedSteps(preKill).map(([id, s]) => [id, s.completedAt ?? '']),
    );
    const killIssuedAt = Date.now();

    // 3. Crash the pod. --grace-period=0 --force = SIGKILL semantics: no
    //    graceful shutdown, no run cancellation — a real crash.
    const victim = platformApiPods()[0];
    sh(`kubectl delete pod -n ${NAMESPACE} ${victim} --grace-period=0 --force`);

    // 4. Wait for a REPLACEMENT pod (different name) to be Running & Ready.
    await expect
      .poll(
        () => {
          try {
            const pods = platformApiPods().filter((p) => p !== victim);
            if (pods.length === 0) return false;
            const ready = sh(
              `kubectl get pod -n ${NAMESPACE} ${pods[0]} -o jsonpath='{.status.containerStatuses[0].ready}'`,
            );
            return ready.includes('true');
          } catch {
            return false;
          }
        },
        { timeout: 180_000, intervals: [2_000] },
      )
      .toBe(true);

    // 5. The SAME runId must reach `completed` on the replacement pod.
    //    (Along the way the row passes through interrupted → claimed →
    //    resumed; polling tolerates the API outage window.)
    let finalRun: RunDetail | null = null;
    await expect
      .poll(
        async () => {
          finalRun = await fetchRun(request, sub, pipelineId, runId);
          return finalRun?.status ?? 'unreachable';
        },
        { timeout: 150_000, intervals: [1_000] },
      )
      .toBe('completed');

    // 6. Never trust the run status — assert the step records.
    const finalSteps = finalRun!.steps ?? {};
    const expectedIds = ['trigger', ...Array.from({ length: CHAIN_LENGTH }, (_, i) => `t${i + 1}`)];
    for (const id of expectedIds) {
      expect(finalSteps[id], `step ${id} missing from the persisted run`).toBeTruthy();
      expect(finalSteps[id]!.status, `step ${id} not completed`).toBe('completed');
    }

    // 7. THE DURABLE PROOF — pre-kill completed steps were NOT re-executed:
    //    their original completedAt timestamps survive verbatim. The two
    //    most-recent pre-kill completions are exempt: the checkpoint frontier
    //    is at-least-once, so the step in flight at crash time (and at most
    //    one just-completed neighbour racing the last checkpoint write) may
    //    legitimately re-run. Everything older MUST be untouched.
    const ordered = [...preKillCompleted.entries()].sort((a, b) => a[1].localeCompare(b[1]));
    const mustBePreserved = ordered.slice(0, Math.max(1, ordered.length - 2));
    for (const [id, originalCompletedAt] of mustBePreserved) {
      expect(
        finalSteps[id]?.completedAt,
        `step ${id} was re-executed after resume (completedAt changed)`,
      ).toBe(originalCompletedAt);
    }

    //    Re-execution also mints duplicate step keys (`tN:2`) in the
    //    persisted summary — at most the bounded at-least-once window may
    //    exist, and never for the preserved prefix.
    const dupKeys = Object.keys(finalSteps).filter((k) => /:\d+$/.test(k));
    expect(dupKeys.length, `unexpected re-executions: ${dupKeys.join(', ')}`).toBeLessThanOrEqual(2);
    for (const [id] of mustBePreserved) {
      expect(finalSteps[`${id}:2`], `preserved step ${id} has a duplicate execution`).toBeUndefined();
    }

    // 8. The run's execution provably SPANNED the outage: earliest-to-latest
    //    step completion must exceed the pod respawn time. An uninterrupted
    //    run of this pipeline finishes in ~8s; only crash + resume can
    //    stretch it past the outage window.
    const allCompletedAts = Object.values(finalSteps)
      .map((s) => s.completedAt)
      .filter((v): v is string => Boolean(v))
      .sort();
    const spreadMs =
      Date.parse(allCompletedAts[allCompletedAts.length - 1]) - Date.parse(allCompletedAts[0]);
    const outageMs = Date.now() - killIssuedAt;
    expect(spreadMs, 'step completions do not span the pod outage — did the kill land mid-run?')
      .toBeGreaterThan(Math.min(15_000, outageMs / 2));
  });
});
