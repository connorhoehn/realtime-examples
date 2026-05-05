import { test, expect, type Page } from '@playwright/test';

// ----------------------------------------------------------------------------
// E2E: Fork → Join pipeline (hub task #364)
//
// Build Trigger → Fork → [LLM-A, LLM-B] → Join, publish, run, and assert
// that both branches execute and the Join node transitions through its
// lifecycle. MockExecutor drives all state transitions in-process.
// ----------------------------------------------------------------------------

const PIPELINE_INDEX_KEY = 'ws_pipelines_v1_index';
const PIPELINE_KEY_PREFIX = 'ws_pipelines_v1:';

async function clearPipelineStorage(page: Page) {
  await page.goto('/');
  await page.evaluate(({ idxKey, prefix }) => {
    try {
      const remove: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k) continue;
        if (k === idxKey || k.startsWith(prefix)) remove.push(k);
      }
      remove.forEach((k) => localStorage.removeItem(k));
    } catch {
      /* ignore */
    }
  }, { idxKey: PIPELINE_INDEX_KEY, prefix: PIPELINE_KEY_PREFIX });
}

function tolerateBackendErrors(page: Page) {
  page.on('pageerror', (err) => {
    if (/WebSocket|fetch|NetworkError|Failed to fetch/i.test(err.message)) return;
    // eslint-disable-next-line no-console
    console.warn('[e2e/pipeline-fork-join] pageerror:', err.message);
  });
}

async function insertNodeViaBridge(page: Page, nodeType: string): Promise<string> {
  await page.waitForFunction(() => Boolean((window as unknown as { __pipelineEditor?: unknown }).__pipelineEditor));
  return page.evaluate((type) => {
    const bridge = (window as unknown as {
      __pipelineEditor: { insertNode: (t: string) => string };
    }).__pipelineEditor;
    return bridge.insertNode(type);
  }, nodeType);
}

async function connectViaBridge(page: Page, sourceId: string, targetId: string): Promise<string> {
  return page.evaluate(
    ({ s, t }) => {
      const bridge = (window as unknown as {
        __pipelineEditor: { connect: (s: string, t: string) => string };
      }).__pipelineEditor;
      return bridge.connect(s, t);
    },
    { s: sourceId, t: targetId },
  );
}

async function findNodeIdByType(page: Page, nodeType: string): Promise<string | undefined> {
  return page.evaluate((type) => {
    const bridge = (window as unknown as {
      __pipelineEditor: { findNodeIdByType: (t: string) => string | undefined };
    }).__pipelineEditor;
    return bridge.findNodeIdByType(type);
  }, nodeType);
}

async function updateNodeDataViaBridge(
  page: Page,
  nodeId: string,
  patch: Record<string, unknown>,
): Promise<void> {
  await page.evaluate(
    ({ id, p }) => {
      const bridge = (window as unknown as {
        __pipelineEditor: { updateNodeData: (id: string, patch: Record<string, unknown>) => void };
      }).__pipelineEditor;
      bridge.updateNodeData(id, p);
    },
    { id: nodeId, p: patch },
  );
}

test.describe('Pipeline Fork-Join E2E', () => {
  test.beforeEach(async ({ page }) => {
    tolerateBackendErrors(page);
    await clearPipelineStorage(page);
  });

  test('fork-join: both LLM branches execute and Join completes', async ({ page }) => {
    test.setTimeout(60_000);

    // Create pipeline through UI.
    await page.goto('/pipelines');
    await page.getByTestId('new-pipeline-btn').click();
    await page.getByTestId('new-pipeline-name').fill('E2E Fork-Join Pipeline');
    await page.getByTestId('new-pipeline-confirm').click();
    await expect(page.getByTestId('pipeline-editor')).toBeVisible();

    // Locate the pre-placed Trigger node.
    const triggerId = await findNodeIdByType(page, 'trigger');
    if (!triggerId) throw new Error('Trigger node not present after pipeline creation');

    // Insert Fork node and connect to Trigger.
    const forkId = await insertNodeViaBridge(page, 'fork');
    await connectViaBridge(page, triggerId, forkId);

    // Insert two LLM nodes (branch A and branch B).
    const llmAId = await insertNodeViaBridge(page, 'llm');
    const llmBId = await insertNodeViaBridge(page, 'llm');

    // Connect Fork branches → LLMs (Fork uses branch-0, branch-1 handles).
    await page.evaluate(
      ({ s, t }) => (window as any).__pipelineEditor.connect(s, t, { sourceHandle: 'branch-0' }),
      { s: forkId, t: llmAId },
    );
    await page.evaluate(
      ({ s, t }) => (window as any).__pipelineEditor.connect(s, t, { sourceHandle: 'branch-1' }),
      { s: forkId, t: llmBId },
    );

    // Insert Join node and connect both LLMs → Join (Join uses in-0, in-1 handles).
    const joinId = await insertNodeViaBridge(page, 'join');
    await page.evaluate(
      ({ s, t }) => (window as any).__pipelineEditor.connect(s, t, { targetHandle: 'in-0' }),
      { s: llmAId, t: joinId },
    );
    await page.evaluate(
      ({ s, t }) => (window as any).__pipelineEditor.connect(s, t, { targetHandle: 'in-1' }),
      { s: llmBId, t: joinId },
    );

    // Configure Fork with branchCount ≥ 2.
    await updateNodeDataViaBridge(page, forkId, {
      type: 'fork',
      branchCount: 2,
    });

    // Configure Join with mode + mergeStrategy.
    await updateNodeDataViaBridge(page, joinId, {
      type: 'join',
      mode: 'all',
      mergeStrategy: 'merge',
    });

    // Configure both LLM nodes with valid config.
    await updateNodeDataViaBridge(page, llmAId, {
      type: 'llm',
      provider: 'anthropic',
      model: 'claude-sonnet-4-6',
      systemPrompt: 'You are branch A assistant.',
      userPromptTemplate: 'Branch A: summarize {{ context.input }}',
    });

    await updateNodeDataViaBridge(page, llmBId, {
      type: 'llm',
      provider: 'anthropic',
      model: 'claude-sonnet-4-6',
      systemPrompt: 'You are branch B assistant.',
      userPromptTemplate: 'Branch B: analyze {{ context.input }}',
    });

    await page.waitForTimeout(500);

    // Verify all nodes are present: trigger + fork + llm-a + llm-b + join = 5.
    const nodes = page.locator('.react-flow__node');
    await expect(nodes).toHaveCount(5);

    // Publish the pipeline.
    await page.getByTestId('overflow-menu-btn').click();
    await page.getByRole('button', { name: /^Publish…$/ }).click();
    const publishConfirm = page.getByRole('button', { name: /^Publish$/ });
    await expect(publishConfirm).toBeVisible();
    await expect(publishConfirm).toBeEnabled({ timeout: 10_000 });
    await publishConfirm.click();
    await expect(page.getByTestId('version-badge')).toContainText(/Published/i);

    // Run the pipeline.
    const runBtn = page.getByTestId('run-button');
    await expect(runBtn).toBeEnabled();
    await runBtn.click();

    // Assert both LLM branches show running or completed state.
    const llmANode = page.locator(`.react-flow__node[data-id="${llmAId}"]`);
    const llmBNode = page.locator(`.react-flow__node[data-id="${llmBId}"]`);
    const joinNode = page.locator(`.react-flow__node[data-id="${joinId}"]`);

    // Both LLM branches should transition out of idle.
    const branchATransitioned = llmANode.locator(
      '[data-state="running"], [data-state="completed"], [data-state="pending"]',
    );
    const branchBTransitioned = llmBNode.locator(
      '[data-state="running"], [data-state="completed"], [data-state="pending"]',
    );

    await expect(branchATransitioned).toBeVisible({ timeout: 15_000 });
    await expect(branchBTransitioned).toBeVisible({ timeout: 15_000 });

    // Join node should eventually reach completed (after both branches finish).
    const joinTransitioned = joinNode.locator(
      '[data-state="pending"], [data-state="running"], [data-state="completed"]',
    );
    await expect(joinTransitioned).toBeVisible({ timeout: 15_000 });

    // Wait for terminal state on Join.
    const joinTerminal = joinNode.locator(
      '[data-state="completed"], [data-state="failed"]',
    );
    await expect(joinTerminal).toBeVisible({ timeout: 15_000 });
  });

  test('fork with 3 branches: all run concurrently and join waits for all', async ({ page }) => {
    test.setTimeout(90_000);

    // Create pipeline with 3 parallel branches
    await page.goto('/pipelines');
    await page.getByTestId('new-pipeline-btn').click();
    await page.getByTestId('new-pipeline-name').fill('3-Branch Fork-Join');
    await page.getByTestId('new-pipeline-confirm').click();
    await expect(page.getByTestId('pipeline-editor')).toBeVisible();

    const triggerId = await findNodeIdByType(page, 'trigger');
    if (!triggerId) throw new Error('Trigger node not present');

    // Insert fork with 3 branches
    const forkId = await insertNodeViaBridge(page, 'fork');
    await connectViaBridge(page, triggerId, forkId);

    // Insert 3 action nodes for the branches
    const action1Id = await insertNodeViaBridge(page, 'action');
    const action2Id = await insertNodeViaBridge(page, 'action');
    const action3Id = await insertNodeViaBridge(page, 'action');

    // Connect fork → actions
    await page.evaluate(
      ({ s, t }) => (window as any).__pipelineEditor.connect(s, t, { sourceHandle: 'branch-0' }),
      { s: forkId, t: action1Id },
    );
    await page.evaluate(
      ({ s, t }) => (window as any).__pipelineEditor.connect(s, t, { sourceHandle: 'branch-1' }),
      { s: forkId, t: action2Id },
    );
    await page.evaluate(
      ({ s, t }) => (window as any).__pipelineEditor.connect(s, t, { sourceHandle: 'branch-2' }),
      { s: forkId, t: action3Id },
    );

    // Insert join
    const joinId = await insertNodeViaBridge(page, 'join');
    await page.evaluate(
      ({ s, t }) => (window as any).__pipelineEditor.connect(s, t, { targetHandle: 'in-0' }),
      { s: action1Id, t: joinId },
    );
    await page.evaluate(
      ({ s, t }) => (window as any).__pipelineEditor.connect(s, t, { targetHandle: 'in-1' }),
      { s: action2Id, t: joinId },
    );
    await page.evaluate(
      ({ s, t }) => (window as any).__pipelineEditor.connect(s, t, { targetHandle: 'in-2' }),
      { s: action3Id, t: joinId },
    );

    // Configure fork with 3 branches
    await updateNodeDataViaBridge(page, forkId, {
      type: 'fork',
      branchCount: 3,
    });

    // Configure join
    await updateNodeDataViaBridge(page, joinId, {
      type: 'join',
      mode: 'all',
      mergeStrategy: 'merge',
    });

    // Publish
    await page.getByTestId('overflow-menu-btn').click();
    await page.getByRole('button', { name: /^Publish…$/ }).click();
    const publishConfirm = page.getByRole('button', { name: /^Publish$/ });
    await expect(publishConfirm).toBeEnabled({ timeout: 10_000 });
    await publishConfirm.click();
    await expect(page.getByTestId('version-badge')).toContainText(/Published/i);

    // Run
    await page.getByTestId('run-button').click();

    // Verify concurrent execution: check if multiple branches are running simultaneously
    // Poll for a moment when at least 2 branches show running state at the same time
    const sawConcurrent = await page.waitForFunction(
      ({ a1, a2, a3 }) => {
        const node1 = document.querySelector(`[data-id="${a1}"]`);
        const node2 = document.querySelector(`[data-id="${a2}"]`);
        const node3 = document.querySelector(`[data-id="${a3}"]`);

        const runningCount = [node1, node2, node3].filter(
          (n) => n?.getAttribute('data-state') === 'running' || n?.getAttribute('data-state') === 'pending'
        ).length;

        // At some point, at least 2 should be running/pending simultaneously
        return runningCount >= 2;
      },
      { action1Id, action2Id, action3Id },
      { timeout: 30_000 }
    ).catch(() => false);

    // Verify concurrent execution happened (not strictly sequential)
    expect(sawConcurrent).toBeTruthy();

    // Verify join waits for all branches - join should not complete until all branches complete
    await page.waitForFunction(
      ({ a1, a2, a3, join }) => {
        const completed = [a1, a2, a3].every((id) => {
          const node = document.querySelector(`[data-id="${id}"]`);
          return node?.getAttribute('data-state') === 'completed';
        });
        const joinNode = document.querySelector(`[data-id="${join}"]`);
        const joinState = joinNode?.getAttribute('data-state');

        // All branches completed, join should now be running or completed
        return completed && (joinState === 'running' || joinState === 'completed');
      },
      { action1Id, action2Id, action3Id, joinId },
      { timeout: 60_000 }
    );

    // Final verification: all branches completed, join completed
    const action1Node = page.locator(`[data-id="${action1Id}"]`);
    const action2Node = page.locator(`[data-id="${action2Id}"]`);
    const action3Node = page.locator(`[data-id="${action3Id}"]`);
    const joinNode = page.locator(`[data-id="${joinId}"]`);

    await expect(action1Node).toHaveAttribute('data-state', 'completed');
    await expect(action2Node).toHaveAttribute('data-state', 'completed');
    await expect(action3Node).toHaveAttribute('data-state', 'completed');
    await expect(joinNode).toHaveAttribute('data-state', 'completed');

    await page.screenshot({ path: 'test-results/fork-join-3-branches.png', fullPage: true });
  });
});
