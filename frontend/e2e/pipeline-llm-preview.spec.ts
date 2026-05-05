import { test, expect } from '@playwright/test';

// ----------------------------------------------------------------------------
// E2E: LLM node preview with streaming output
//
// Tests the preview feature that lets users see LLM output before running
// a full pipeline. Verifies:
//   1. Preview button appears in LLM config panel
//   2. Clicking preview triggers streaming output
//   3. Text grows over time (streaming, not all-at-once)
//   4. Closing panel cancels the stream
//   5. No lingering network requests after cancellation
//   6. No console errors during preview
//
// Stable selectors (data-testid):
//   config-panel, preview-button, preview-output, preview-close
//
// Environment:
//   - Vite dev server on http://localhost:5174
//   - VITE_DEV_BYPASS_AUTH=true
//   - Backend with LLM client configured (or mock mode)
// ----------------------------------------------------------------------------

test.describe('LLM Node Preview', () => {
  test.beforeEach(async ({ page }) => {
    page.on('pageerror', (err) => {
      if (/WebSocket|fetch|NetworkError|Failed to fetch/i.test(err.message)) return;
      console.warn('[e2e/pipeline-llm-preview] pageerror:', err.message);
    });

    // Clear storage
    await page.goto('/');
    await page.evaluate(() => {
      const keys: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && (k === 'ws_pipelines_v1_index' || k.startsWith('ws_pipelines_v1:'))) {
          keys.push(k);
        }
      }
      keys.forEach((k) => localStorage.removeItem(k));
    });
  });

  test('LLM preview shows streaming output incrementally', async ({ page }) => {
    test.setTimeout(90_000);

    // Create pipeline
    await page.goto('/pipelines');
    await page.getByTestId('new-pipeline-btn').click();
    await page.getByTestId('new-pipeline-name').fill('LLM Preview Test');
    await page.getByTestId('new-pipeline-confirm').click();

    await expect(page.getByTestId('pipeline-editor')).toBeVisible();
    await page.waitForFunction(() => Boolean((window as any).__pipelineEditor));

    // Insert LLM node
    const llmId = await page.evaluate(() => (window as any).__pipelineEditor.insertNode('llm'));

    // Click LLM node to open config
    const llmNode = page.locator(`.react-flow__node[data-id="${llmId}"]`);
    await llmNode.click();

    const configPanel = page.getByTestId('config-panel');
    await expect(configPanel).toBeVisible();

    // Fill in LLM configuration
    const systemPrompt = configPanel.locator('[contenteditable="true"], textarea').filter({ hasText: /system/i }).first();
    if (await systemPrompt.isVisible().catch(() => false)) {
      await systemPrompt.fill('You are a helpful assistant.');
    }

    const userPrompt = configPanel.locator('[contenteditable="true"], textarea').filter({ hasText: /user|prompt/i }).first();
    if (await userPrompt.isVisible().catch(() => false)) {
      await userPrompt.fill('Say hello in 3 sentences');
    }

    // Look for preview button
    const previewButton = configPanel.getByTestId('preview-button').or(
      configPanel.getByRole('button', { name: /preview/i }),
    );

    await expect(previewButton.first()).toBeVisible({ timeout: 5_000 });
    await previewButton.first().click();

    // Wait for preview output area to appear
    const previewOutput = configPanel.getByTestId('preview-output').or(
      configPanel.locator('[role="region"]').filter({ hasText: /preview|output/i }),
    );

    await expect(previewOutput.first()).toBeVisible({ timeout: 10_000 });

    // Verify streaming - content should grow over time
    let initialLength = 0;
    let finalLength = 0;

    await page.waitForTimeout(1000);
    const initialText = await previewOutput.first().textContent();
    initialLength = initialText?.length || 0;

    // Wait for more content to stream in
    await page.waitForTimeout(2000);
    const finalText = await previewOutput.first().textContent();
    finalLength = finalText?.length || 0;

    // Verify content grew (streaming behavior)
    expect(finalLength).toBeGreaterThan(initialLength);
    expect(finalLength).toBeGreaterThan(10); // Should have some substantial content

    // Take screenshot of preview
    await page.screenshot({ path: 'test-results/llm-preview-streaming.png', fullPage: true });
  });

  test('closing config panel cancels preview stream', async ({ page }) => {
    test.setTimeout(90_000);

    // Track network requests
    const requests: string[] = [];
    page.on('request', (req) => {
      if (req.url().includes('llm') || req.url().includes('preview') || req.url().includes('anthropic') || req.url().includes('bedrock')) {
        requests.push(req.url());
      }
    });

    // Create pipeline with LLM node
    await page.goto('/pipelines');
    await page.getByTestId('new-pipeline-btn').click();
    await page.getByTestId('new-pipeline-name').fill('Cancel Preview Test');
    await page.getByTestId('new-pipeline-confirm').click();

    await expect(page.getByTestId('pipeline-editor')).toBeVisible();
    await page.waitForFunction(() => Boolean((window as any).__pipelineEditor));

    const llmId = await page.evaluate(() => (window as any).__pipelineEditor.insertNode('llm'));
    const llmNode = page.locator(`.react-flow__node[data-id="${llmId}"]`);
    await llmNode.click();

    const configPanel = page.getByTestId('config-panel');
    await expect(configPanel).toBeVisible();

    // Configure
    const systemPrompt = configPanel.locator('[contenteditable="true"], textarea').first();
    if (await systemPrompt.isVisible().catch(() => false)) {
      await systemPrompt.fill('You are helpful.');
    }

    // Start preview
    const previewButton = configPanel.getByTestId('preview-button').or(
      configPanel.getByRole('button', { name: /preview/i }),
    );
    await previewButton.first().click({ timeout: 5_000 });

    // Wait for preview to start
    const previewOutput = configPanel.getByTestId('preview-output').or(
      configPanel.locator('[role="region"]'),
    );
    await expect(previewOutput.first()).toBeVisible({ timeout: 10_000 });

    const requestCountBeforeClose = requests.length;

    // Close config panel (click outside or press Escape)
    await page.keyboard.press('Escape');

    // Or click close button if exists
    const closeButton = configPanel.getByTestId('config-panel-close').or(
      configPanel.getByRole('button', { name: /close|×/i }),
    );
    if (await closeButton.isVisible().catch(() => false)) {
      await closeButton.click();
    }

    // Config panel should close
    await expect(configPanel).not.toBeVisible({ timeout: 5_000 });

    // Wait a moment to ensure no new requests fire
    await page.waitForTimeout(2000);

    const requestCountAfterClose = requests.length;

    // Verify stream was cancelled - no flood of new requests after close
    const newRequestsAfterClose = requestCountAfterClose - requestCountBeforeClose;
    expect(newRequestsAfterClose).toBeLessThan(5); // Allow a few trailing requests but not continuous streaming
  });

  test('preview handles errors gracefully with user-friendly message', async ({ page }) => {
    test.setTimeout(60_000);

    // Create pipeline
    await page.goto('/pipelines');
    await page.getByTestId('new-pipeline-btn').click();
    await page.getByTestId('new-pipeline-name').fill('Error Preview Test');
    await page.getByTestId('new-pipeline-confirm').click();

    await expect(page.getByTestId('pipeline-editor')).toBeVisible();
    await page.waitForFunction(() => Boolean((window as any).__pipelineEditor));

    const llmId = await page.evaluate(() => (window as any).__pipelineEditor.insertNode('llm'));
    const llmNode = page.locator(`.react-flow__node[data-id="${llmId}"]`);
    await llmNode.click();

    const configPanel = page.getByTestId('config-panel');

    // Set invalid configuration (e.g., empty prompts or invalid model)
    const modelField = configPanel.locator('select, input').filter({ hasText: /model/i }).first();
    if (await modelField.isVisible().catch(() => false)) {
      await modelField.fill('invalid-model-xyz');
    }

    // Try to preview with invalid config
    const previewButton = configPanel.getByTestId('preview-button').or(
      configPanel.getByRole('button', { name: /preview/i }),
    );

    if (await previewButton.isVisible().catch(() => false)) {
      await previewButton.click();

      // Should show error message (not crash)
      const errorMessage = configPanel.locator('text=/error|failed|invalid/i').first();

      // Either an error message appears, or preview just doesn't start
      const hasError = await errorMessage.isVisible({ timeout: 10_000 }).catch(() => false);
      const hasOutput = await configPanel.getByTestId('preview-output').isVisible({ timeout: 5_000 }).catch(() => false);

      // One of these should be true: either error shown, or no output (graceful handling)
      expect(hasError || !hasOutput).toBe(true);
    }
  });

  test('no console errors during preview lifecycle', async ({ page }) => {
    test.setTimeout(90_000);

    const consoleErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        const text = msg.text();
        // Filter out expected network errors
        if (!/WebSocket|fetch|NetworkError|Failed to fetch/i.test(text)) {
          consoleErrors.push(text);
        }
      }
    });

    // Create and configure pipeline
    await page.goto('/pipelines');
    await page.getByTestId('new-pipeline-btn').click();
    await page.getByTestId('new-pipeline-name').fill('Console Check');
    await page.getByTestId('new-pipeline-confirm').click();

    await expect(page.getByTestId('pipeline-editor')).toBeVisible();
    await page.waitForFunction(() => Boolean((window as any).__pipelineEditor));

    const llmId = await page.evaluate(() => (window as any).__pipelineEditor.insertNode('llm'));
    const llmNode = page.locator(`.react-flow__node[data-id="${llmId}"]`);
    await llmNode.click();

    const configPanel = page.getByTestId('config-panel');
    const prompt = configPanel.locator('[contenteditable="true"], textarea').first();
    if (await prompt.isVisible().catch(() => false)) {
      await prompt.fill('Test prompt');
    }

    // Trigger preview
    const previewButton = configPanel.getByTestId('preview-button').or(
      configPanel.getByRole('button', { name: /preview/i }),
    );
    if (await previewButton.isVisible().catch(() => false)) {
      await previewButton.click();

      // Wait for preview
      await page.waitForTimeout(3000);

      // Close panel
      await page.keyboard.press('Escape');
    }

    // Wait for any deferred errors
    await page.waitForTimeout(1000);

    // Verify no unexpected console errors
    expect(consoleErrors).toHaveLength(0);
  });
});
