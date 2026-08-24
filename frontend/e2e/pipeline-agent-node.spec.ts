import { test, expect, type Locator } from '@playwright/test';
import {
  connectNodes,
  createPipeline,
  fetchStoredDefinition,
  findNodeIdByType,
  getDefinition,
  insertNode,
  nodeCard,
  publishPipeline,
  runPipeline,
  seedPipelineViaApi,
  selectNode,
  tolerateBackendErrors,
  updateNodeData,
  useIsolatedIdentity,
  waitForRunStatus,
} from './helpers/pipelines';

// ----------------------------------------------------------------------------
// E2E: authoring an `agent` pipeline node
//
// The `agent` node runs a real Claude agent loop — several turns, with tool
// use — instead of the single completion an `llm` node performs. Its one
// genuinely dangerous property is the tool allowlist, and this spec is
// mostly about that:
//
//   TOOLS ARE DEFAULT-DENY. An absent or empty `allowedTools` grants the
//   agent NO tools, at which point the loop degenerates into one expensive
//   completion and the step is honestly marked `toolless`. That is a legal
//   configuration, so nothing blocks it — which means the ONLY thing
//   standing between an author and accidentally shipping it is the editor
//   saying so, on the canvas and in the config panel, and the empty array
//   surviving all the way to the stored definition.
//
// ASSERTION DISCIPLINE. Every assertion below names something only this
// feature can produce — the `agent-config` panel, the exact
// "Allowed tools (N)" counter, the "no tools" canvas body, the persisted
// `data.allowedTools`. Deliberately avoided:
//   - `toBeVisible()` on its own. It passed for a button painting near-black
//     on black elsewhere in this suite. The canvas-signal test below reads
//     the computed colors and checks real contrast.
//   - Any assertion a sidebar, palette entry, or generic panel chrome could
//     satisfy. The palette also contains the word "Agent"; a text match on
//     it would pass with the node itself completely broken.
//
// RATE LIMITS. Pipeline reads are capped at 200 GET/min per subject, so
// every test takes its own identity via useIsolatedIdentity(). Sharing one
// produces 429s that read as product bugs.
// ----------------------------------------------------------------------------

/** Contract default — PipelineEditorContext.defaultNodeData('agent'). */
const DEFAULT_MAX_TURNS = 8;
const DEFAULT_TIMEOUT_MS = 120_000;

interface AgentNodeShape {
  id: string;
  type: string;
  data: {
    type?: string;
    prompt?: string;
    model?: string;
    allowedTools?: string[];
    maxTurns?: number;
    timeoutMs?: number;
  };
}

interface EdgeShape {
  source: string;
  target: string;
  sourceHandle?: string;
  targetHandle?: string;
}

/** The agent node inside a definition body, whatever shape it arrived in. */
function agentNodeOf(body: unknown): AgentNodeShape | undefined {
  const nodes = (body as { nodes?: AgentNodeShape[] } | null)?.nodes ?? [];
  return nodes.find((n) => n.type === 'agent');
}

function edgesOf(body: unknown): EdgeShape[] {
  return (body as { edges?: EdgeShape[] } | null)?.edges ?? [];
}

/**
 * Contract-shaped `AgentStepOutput`, as GET /runs/:runId returns it.
 * Loosened to `unknown` fields so a WRONG shape fails an assertion rather
 * than a cast.
 */
interface AgentStepOutputShape {
  text?: unknown;
  turns?: unknown;
  toolCalls?: unknown;
  model?: unknown;
  stopReason?: unknown;
  toolless?: unknown;
  tokensIn?: unknown;
  tokensOut?: unknown;
}

/**
 * sRGB relative luminance → WCAG contrast ratio.
 *
 * Exists because `toBeVisible()` is not a claim about legibility: an element
 * painting its text in the same color as its background is "visible" and
 * completely unreadable. The canvas warning is load-bearing, so this spec
 * checks it is actually distinguishable rather than merely present.
 */
function contrastRatio(fg: [number, number, number], bg: [number, number, number]): number {
  const lum = (c: [number, number, number]) => {
    const [r, g, b] = c.map((v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [a, b] = [lum(fg), lum(bg)].sort((x, y) => y - x);
  return (a + 0.05) / (b + 0.05);
}

function parseRgb(css: string): [number, number, number] | null {
  const m = /rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/.exec(css);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/**
 * Text color of an element and the first non-transparent background painted
 * behind it. Takes a Playwright locator (not a CSS string) so the caller can
 * target the warning span by its text — `document.querySelector` has no
 * `:text()` engine.
 */
async function effectiveColors(target: Locator): Promise<{ color: string; background: string }> {
  return target.evaluate((el) => {
    const color = getComputedStyle(el).color;
    let node: Element | null = el;
    let background = 'rgb(255, 255, 255)';
    while (node) {
      const bg = getComputedStyle(node).backgroundColor;
      if (bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') {
        background = bg;
        break;
      }
      node = node.parentElement;
    }
    return { color, background };
  });
}

test.describe('Pipeline editor — agent node authoring', () => {
  let sub: string;

  test.beforeEach(async ({ page }, testInfo) => {
    tolerateBackendErrors(page, 'pipeline-agent-node');
    sub = await useIsolatedIdentity(page, testInfo.title);
  });

  test('a freshly inserted agent node is default-deny, on the canvas and in the panel', async ({
    page,
  }) => {
    await createPipeline(page, 'Agent default deny');
    const agentId = await insertNode(page, 'agent');
    expect(agentId, 'the editor should mint an id for the agent node').toBeTruthy();

    // ── Canvas face ───────────────────────────────────────────────────────
    // "no tools" is text only AgentNode can emit, and only for an empty
    // allowlist. A palette entry or sidebar cannot satisfy this.
    const card = nodeCard(page, agentId);
    await expect(card).toContainText('no tools');

    // ── Config panel ──────────────────────────────────────────────────────
    await selectNode(page, agentId);
    await expect(page.getByTestId('agent-config')).toBeAttached();

    // The counter is the unambiguous statement of what is granted.
    await expect(page.getByTestId('agent-tools')).toContainText('Allowed tools (0)');

    // …and the panel says what that MEANS, not merely that the list is empty.
    // …and the panel says what that MEANS, in the same vocabulary the run
    // detail will use later (`toolless`), not merely that the list is empty.
    const notice = page.getByTestId('agent-tools-notice');
    await expect(notice).toContainText(/No tools selected/i);
    await expect(notice).toContainText(/plain completion/i);
    await expect(notice).toContainText('toolless: true');
    await expect(notice).toContainText(/expensive LLM step/i);

    // Every tool starts denied.
    for (const tool of ['Read', 'Write', 'Edit', 'Bash', 'Glob', 'Grep']) {
      await expect(page.getByTestId(`agent-tool-${tool}`)).not.toBeChecked();
    }

    // The editor's own working definition agrees — the empty array is real
    // data, not just a rendering choice.
    const def = await getDefinition(page);
    const node = def?.nodes.find((n) => n.id === agentId);
    expect(node?.data.type).toBe('agent');
    expect(node?.data.allowedTools).toEqual([]);
    expect(node?.data.maxTurns).toBe(DEFAULT_MAX_TURNS);
    expect(node?.data.timeoutMs).toBe(DEFAULT_TIMEOUT_MS);
  });

  test('the toolless canvas warning is legible, not merely present', async ({ page }) => {
    await createPipeline(page, 'Agent warning legible');
    const agentId = await insertNode(page, 'agent');
    const card = nodeCard(page, agentId);

    await expect(card).toContainText('no tools');

    // The warning span itself, located by its text rather than by class so
    // this does not couple to a Tailwind token name.
    const warning = card.getByText(/no tools/);
    await expect(warning).toBeVisible();

    const measured = await effectiveColors(warning);
    const fg = parseRgb(measured.color);
    const bg = parseRgb(measured.background);
    expect(fg, `unparseable color ${measured.color}`).not.toBeNull();
    expect(bg, `unparseable background ${measured.background}`).not.toBeNull();

    // The failure this catches is the one that has already burned this
    // codebase: an element that satisfies toBeVisible() while painting
    // itself into its own background.
    const ratio = contrastRatio(fg!, bg!);
    expect(
      ratio,
      `toolless warning paints ${measured.color} on ${measured.background} — contrast ${ratio.toFixed(2)}:1`,
    ).toBeGreaterThan(3);

    // …and it must be a DIFFERENT color from an ordinary, tool-armed node,
    // or it is not a warning at all — just the normal body text.
    await updateNodeData(page, agentId, { allowedTools: ['Read'] });
    await expect(card).toContainText('1 tool');
    const armed = await effectiveColors(card.getByText(/1 tool/));
    expect(
      armed.color,
      'toolless and tool-armed nodes paint their body identically — the warning carries no signal',
    ).not.toBe(measured.color);
  });

  test('granting a tool is additive and narrows the warning', async ({ page }) => {
    await createPipeline(page, 'Agent grant tool');
    const agentId = await insertNode(page, 'agent');
    await selectNode(page, agentId);

    await page.getByTestId('agent-tool-Read').check();
    await expect(page.getByTestId('agent-tools')).toContainText('Allowed tools (1)');

    // The alarm copy is gone — this is no longer a toolless agent.
    const notice = page.getByTestId('agent-tools-notice');
    await expect(notice).toContainText(/only the ticked tools are available/i);
    await expect(notice).not.toContainText(/No tools selected/i);
    await expect(notice).not.toContainText(/toolless/i);

    // Grant a second one; the first must survive. Implicit widening (or
    // replacement) is the failure this catches.
    await page.getByTestId('agent-tool-Grep').check();
    await expect(page.getByTestId('agent-tools')).toContainText('Allowed tools (2)');
    await expect(page.getByTestId('agent-tool-Read')).toBeChecked();

    // Nothing else got swept in.
    for (const denied of ['Write', 'Edit', 'Bash', 'WebFetch', 'WebSearch']) {
      await expect(page.getByTestId(`agent-tool-${denied}`)).not.toBeChecked();
    }

    const def = await getDefinition(page);
    expect(def?.nodes.find((n) => n.id === agentId)?.data.allowedTools).toEqual(['Read', 'Grep']);

    // The canvas face tracks the grant.
    await expect(nodeCard(page, agentId)).toContainText('2 tools');
  });

  test('an authored agent node round-trips through platform-api', async ({ page, request }) => {
    const { id } = await createPipeline(page, 'Agent persistence');
    const agentId = await insertNode(page, 'agent');

    await updateNodeData(page, agentId, {
      prompt: 'Find every TODO under src/ and summarise them by file.',
      systemPrompt: 'You are a meticulous code archaeologist.',
      model: 'opus',
      allowedTools: ['Grep', 'Read'],
      maxTurns: 5,
      timeoutMs: 60_000,
    });

    // The editor autosaves (debounced); `save-status` reads "Saving…" while
    // dirty and settles to "✓ Saved". We wait on the settle rather than
    // firing a synthetic PUT — the point is that the EDITOR's own
    // serialisation of an agent node is what platform-api accepts.
    await expect(page.getByTestId('save-status')).toContainText('Saved', { timeout: 15_000 });

    const stored = await fetchStoredDefinition(request, id, sub);
    expect(stored.status, 'the saved definition should be readable back').toBe(200);

    const node = agentNodeOf(stored.body);
    expect(node, 'the stored definition should contain an agent node').toBeTruthy();
    expect(node!.data.type).toBe('agent');
    expect(node!.data.prompt).toBe('Find every TODO under src/ and summarise them by file.');
    expect(node!.data.model).toBe('opus');
    expect(node!.data.maxTurns).toBe(5);
    expect(node!.data.timeoutMs).toBe(60_000);
    // The allowlist is the field that must survive verbatim — a backend that
    // dropped or widened it would be granting tools the author never granted.
    expect(node!.data.allowedTools).toEqual(['Grep', 'Read']);
  });

  test('an EMPTY allowlist survives the round trip — absent must not mean "all"', async ({
    page,
    request,
  }) => {
    const { id } = await createPipeline(page, 'Agent empty allowlist persists');
    const agentId = await insertNode(page, 'agent');
    await updateNodeData(page, agentId, { prompt: 'Just answer from the prompt.' });

    await expect(page.getByTestId('save-status')).toContainText('Saved', { timeout: 15_000 });

    const stored = await fetchStoredDefinition(request, id, sub);
    const node = agentNodeOf(stored.body);
    expect(node, 'the stored definition should contain an agent node').toBeTruthy();
    // Either [] or omitted is contract-legal; a non-empty array is NOT.
    expect(node!.data.allowedTools ?? []).toEqual([]);
  });

  test('an agent node with no prompt blocks publish, and filling it unblocks', async ({ page }) => {
    await createPipeline(page, 'Agent prompt gate');
    // A new pipeline already ships with a manual trigger
    // (pipelineStorageRemote.ts:249) — inserting a second one raises
    // MULTIPLE_TRIGGERS and would gate publish for a reason that has
    // nothing to do with the agent node under test.
    const triggerId = await findNodeIdByType(page, 'trigger');
    expect(triggerId, 'a new pipeline should already have a trigger').toBeTruthy();
    const agentId = await insertNode(page, 'agent');
    await connectNodes(page, triggerId!, agentId);

    // Empty prompt is the editor's own default, so this is the state an
    // author lands in the moment they drop the node.
    await selectNode(page, agentId);
    await expect(page.getByTestId('agent-prompt-error')).toContainText(/required/i);
    await expect(page.getByTestId('publish-button')).toBeDisabled();

    await updateNodeData(page, agentId, { prompt: 'Audit the changelog for gaps.' });
    await expect(page.getByTestId('agent-prompt-error')).toHaveCount(0);
    await expect(page.getByTestId('publish-button')).toBeEnabled({ timeout: 10_000 });
  });

  // ──────────────────────────────────────────────────────────────────────
  // THE SILENT SKIP
  //
  // platform-api dispatches to the agent step handler only when `node.type`
  // is EXACTLY "agent", and the executor only walks an edge that carries
  // `sourceHandle: "out"` / `targetHandle: "in"`. Miss any of the three and
  // the run still reports COMPLETED — it just never executed the node. The
  // backend hit this twice: two live triggers "completed" in 64ms having
  // run nothing.
  //
  // That makes "the run completed" worthless as a gate; it is the failure
  // mode itself. The two tests below split the job: one pins the three
  // preconditions deterministically at author time, the other proves the
  // step actually produced a trace at run time.
  // ──────────────────────────────────────────────────────────────────────

  test('the editor emits the exact node.type and handles the executor dispatches on', async ({
    page,
    request,
  }) => {
    const { id } = await createPipeline(page, 'Agent dispatch preconditions');
    const triggerId = await findNodeIdByType(page, 'trigger');
    const agentId = await insertNode(page, 'agent');
    await connectNodes(page, triggerId!, agentId);
    await updateNodeData(page, agentId, { prompt: 'Say something.' });

    await expect(page.getByTestId('save-status')).toContainText('Saved', { timeout: 15_000 });
    const stored = await fetchStoredDefinition(request, id, sub);
    expect(stored.status).toBe(200);

    const node = agentNodeOf(stored.body);
    expect(node, 'the stored definition should contain an agent node').toBeTruthy();

    // Exactly "agent" — not "Agent", not "agent-step", not "llm". A `toBe`
    // on the literal, because a substring or case-insensitive match would
    // pass for precisely the strings that break dispatch.
    expect(node!.type).toBe('agent');
    expect(node!.data.type).toBe('agent');

    // The edge feeding it must carry both handles explicitly. An edge with
    // `sourceHandle: undefined` is the other half of the silent skip.
    const edge = edgesOf(stored.body).find((e) => e.target === node!.id);
    expect(edge, 'the agent node should have an incoming edge').toBeTruthy();
    expect(edge!.sourceHandle).toBe('out');
    expect(edge!.targetHandle).toBe('in');
  });

  test('a live run actually EXECUTES the agent step and records a trace', async ({
    page,
    request,
  }) => {
    test.setTimeout(120_000);

    const { id: pipelineId } = await createPipeline(page, 'Agent live trace');
    const triggerId = await findNodeIdByType(page, 'trigger');
    const agentId = await insertNode(page, 'agent');
    await connectNodes(page, triggerId!, agentId);

    // A prompt whose correct answer is a token nothing else in the system
    // emits. If this word comes back, a model really ran — a stub, a cached
    // response, or a skipped node cannot produce it.
    const TOKEN = 'PINEAPPLE';
    await updateNodeData(page, agentId, {
      prompt: `Reply with exactly the word ${TOKEN} and nothing else.`,
      model: 'haiku',
      allowedTools: [],
      maxTurns: 2,
      timeoutMs: 60_000,
    });
    await publishPipeline(page);

    const runId = await runPipeline(page, request, sub, pipelineId);
    const run = await waitForRunStatus(request, sub, pipelineId, runId, ['completed', 'failed'], 90_000);

    expect(run.status, `run finished ${String(run.status)}`).toBe('completed');

    // ── The assertion the coordinator asked for ────────────────────────
    // A skipped agent node leaves NO step record at all, while the run
    // still reads green. So the step's EXISTENCE is the first gate, ahead
    // of anything about its contents.
    const steps = run.steps as Record<string, { status?: string; output?: AgentStepOutputShape }>;
    expect(
      Object.keys(steps),
      'the agent node produced no step record — the run went green without executing it',
    ).toContain(agentId);

    const step = steps[agentId];
    expect(step.status).toBe('completed');

    // ── …and it produced a real AgentStepOutput, not an empty object ───
    const out = step.output;
    expect(out, 'the agent step recorded no output').toBeTruthy();

    // turns >= 1 is the load-bearing one: a node that was dispatched but
    // never ran the loop would report 0.
    expect(typeof out!.turns).toBe('number');
    expect(out!.turns as number).toBeGreaterThanOrEqual(1);

    expect(typeof out!.text).toBe('string');
    expect((out!.text as string).length).toBeGreaterThan(0);
    expect(out!.text as string).toContain(TOKEN);

    expect(Array.isArray(out!.toolCalls), 'toolCalls must be an array, even when empty').toBe(true);
    expect(typeof out!.model).toBe('string');
    expect((out!.model as string).length).toBeGreaterThan(0);
    expect(out!.stopReason).toBe('complete');

    // Default-deny reached the executor: an empty allowlist really did
    // start the agent with an empty tool set, and the step says so.
    expect(out!.toolless, 'an empty allowlist must record toolless: true').toBe(true);
    expect(out!.toolCalls as unknown[]).toHaveLength(0);

    // The canvas agrees with the server.
    await expect(nodeCard(page, agentId)).toHaveAttribute('data-state', 'completed', {
      timeout: 15_000,
    });
  });

  test('a server-seeded agent pipeline opens with its allowlist intact', async ({
    page,
    request,
  }) => {
    // Proves the read path independently of the write path: a definition
    // this browser session never authored still renders correctly.
    const seeded = await seedPipelineViaApi(request, sub, 'Agent seeded', {
      nodes: [
        {
          id: 'seed-trigger',
          type: 'trigger',
          position: { x: 40, y: 120 },
          data: { type: 'trigger', triggerType: 'manual' },
        },
        {
          id: 'seed-agent',
          type: 'agent',
          position: { x: 360, y: 120 },
          data: {
            type: 'agent',
            prompt: 'Reconcile the invoice totals.',
            model: 'haiku',
            allowedTools: ['Read'],
            maxTurns: 3,
            timeoutMs: 45_000,
          },
        },
      ],
      edges: [
        {
          id: 'seed-edge',
          source: 'seed-trigger',
          sourceHandle: 'out',
          target: 'seed-agent',
          targetHandle: 'in',
        },
      ],
    });

    await page.goto(`/pipelines/${seeded.id}`);
    await expect(page.getByTestId('pipeline-editor')).toBeVisible();

    const agentId = await findNodeIdByType(page, 'agent');
    expect(agentId, 'the seeded agent node should render on the canvas').toBeTruthy();

    // The face reads the granted count back out of stored data.
    await expect(nodeCard(page, agentId!)).toContainText('haiku · 1 tool');

    await selectNode(page, agentId!);
    await expect(page.getByTestId('agent-tools')).toContainText('Allowed tools (1)');
    await expect(page.getByTestId('agent-tool-Read')).toBeChecked();
    await expect(page.getByTestId('agent-tool-Bash')).not.toBeChecked();
  });
});
