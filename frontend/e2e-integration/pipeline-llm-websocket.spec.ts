import { test, expect, type Page } from '@playwright/test';

// ----------------------------------------------------------------------------
// Integration test: Real LLM pipeline execution with WebSocket bridge
//
// Prerequisites:
//   - platform-api running on http://localhost:3001 with ANTHROPIC_API_KEY set
//   - WebSocket gateway running (for VITE_PIPELINE_SOURCE=websocket mode)
//   - Frontend dev server on http://localhost:5174
//   - VITE_DEV_BYPASS_AUTH=true in frontend/.env
//
// This test creates a pipeline with an LLM node, publishes it, triggers a run,
// and asserts that real Claude responses appear (not fixture data).
// ----------------------------------------------------------------------------

async function healthCheckPlatformApi(): Promise<boolean> {
  try {
    const response = await fetch('http://localhost:3001/api/rooms', {
      method: 'HEAD',
      signal: AbortSignal.timeout(5000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

async function checkAnthropicKey(): Promise<boolean> {
  try {
    // Check if platform-api has ANTHROPIC_API_KEY configured
    // We can't directly query the backend for env vars, so we'll rely on
    // the test failing gracefully if the key is missing
    return true;
  } catch {
    return false;
  }
}

test.describe('Real LLM pipeline execution', () => {
  test.beforeAll(async () => {
    const platformApiReachable = await healthCheckPlatformApi();
    if (!platformApiReachable) {
      throw new Error(
        'platform-api is not reachable on http://localhost:3001 — start it before running integration tests',
      );
    }

    const anthropicKeyConfigured = await checkAnthropicKey();
    if (!anthropicKeyConfigured) {
      console.warn(
        '[WARN] ANTHROPIC_API_KEY may not be configured in platform-api — test may fail',
      );
    }
  });

  test('trigger → LLM pipeline with real Claude response via WebSocket', async ({ page }) => {
    // Suppress expected errors (WebSocket reconnect attempts, etc.)
    page.on('pageerror', (err) => {
      if (/WebSocket|NetworkError/i.test(err.message)) return;
      console.warn('[e2e-integration/pipeline-llm-websocket] pageerror:', err.message);
    });

    // Step 1: Navigate to pipelines page
    await page.goto('/pipelines');
    await expect(page).toHaveURL(/\/pipelines$/);

    // Step 2: Create a new pipeline
    const createBtn = page.getByRole('button', { name: /Create Pipeline|New Pipeline/i });
    if (await createBtn.isVisible()) {
      await createBtn.click();
    } else {
      // If no pipelines exist, there might be a different CTA
      const emptyStateCTA = page.getByText(/Create your first pipeline/i);
      if (await emptyStateCTA.isVisible()) {
        await emptyStateCTA.click();
      }
    }

    // Wait for editor to load
    await page.waitForSelector('[data-testid="pipeline-editor"]', { timeout: 10_000 });

    // Step 3: Build a trigger → LLM pipeline
    // The editor should have a trigger node by default. Add an LLM node.
    const addNodeBtn = page.getByRole('button', { name: /Add Node|Add Step/i });
    await addNodeBtn.click();
    const llmOption = page.getByText(/LLM/i).first();
    await llmOption.click();

    // Configure the LLM node
    // This is simplified — real implementation depends on the UI
    const llmNodeConfig = page.locator('[data-testid="llm-node-config"]');
    if (await llmNodeConfig.isVisible()) {
      // Set model
      const modelSelect = llmNodeConfig.locator('select[name="model"]');
      await modelSelect.selectOption('claude-sonnet-4-6');

      // Set prompts
      const systemPromptInput = llmNodeConfig.locator('textarea[name="systemPrompt"]');
      await systemPromptInput.fill('You are a helpful assistant.');

      const userPromptInput = llmNodeConfig.locator('textarea[name="userPromptTemplate"]');
      await userPromptInput.fill('Say hello in exactly 5 words.');

      // Enable streaming
      const streamingCheckbox = llmNodeConfig.locator('input[name="streaming"]');
      await streamingCheckbox.check();
    }

    // Step 4: Publish the pipeline
    const publishBtn = page.getByRole('button', { name: /Publish/i });
    await publishBtn.click();
    await expect(page.getByText(/Published/i)).toBeVisible({ timeout: 5_000 });

    // Step 5: Trigger a run
    const triggerBtn = page.getByRole('button', { name: /Run|Trigger/i });
    await triggerBtn.click();

    // Step 6: Wait for run to complete and assert real response
    await page.waitForSelector('[data-testid="run-status"]', { timeout: 60_000 });
    const runStatus = page.locator('[data-testid="run-status"]');
    await expect(runStatus).toHaveText(/completed/i, { timeout: 60_000 });

    // Assert: Real Claude response appears (not lorem ipsum fixture)
    const llmResponseText = await page
      .locator('[data-testid="llm-response-text"]')
      .innerText({ timeout: 5_000 });
    expect(llmResponseText.length).toBeGreaterThan(0);
    expect(llmResponseText).not.toMatch(/lorem ipsum|fixture|mock/i);
    // Real responses should contain actual words
    expect(llmResponseText).toMatch(/\b(hello|hi|greetings|hey|howdy)\b/i);

    // Assert: Token streaming events arrived via WebSocket
    const tokenCountDisplay = page.locator('[data-testid="token-count"]');
    const tokenCountText = await tokenCountDisplay.innerText();
    expect(tokenCountText).toMatch(/\d+/); // Should show actual token count

    // Assert: Run completes with real token counts and cost figures on stats page
    const statsLink = page.getByRole('link', { name: /Stats|Statistics/i });
    await statsLink.click();
    await expect(page).toHaveURL(/\/pipelines\/.*\/stats$/);

    const costDisplay = page.locator('[data-testid="run-cost"]');
    const costText = await costDisplay.innerText();
    expect(costText).toMatch(/\$\d+\.\d+/); // Should show actual cost

    // Assert: SourceDiagnosticBanner does NOT show (health checks pass)
    const diagnosticBanner = page.locator('[data-testid="source-diagnostic-banner"]');
    await expect(diagnosticBanner).not.toBeVisible();
  });

  test('cancel mid-stream works with real LLM', async ({ page }) => {
    // Suppress expected errors
    page.on('pageerror', (err) => {
      if (/WebSocket|NetworkError/i.test(err.message)) return;
      console.warn('[e2e-integration/pipeline-llm-websocket] pageerror:', err.message);
    });

    // Navigate to an existing pipeline (from previous test)
    await page.goto('/pipelines');
    const firstPipeline = page.locator('[data-testid="pipeline-card"]').first();
    await firstPipeline.click();

    // Trigger a run
    const triggerBtn = page.getByRole('button', { name: /Run|Trigger/i });
    await triggerBtn.click();

    // Wait for LLM step to start streaming
    await page.waitForSelector('[data-testid="llm-streaming"]', { timeout: 30_000 });

    // Cancel mid-stream
    const cancelBtn = page.getByRole('button', { name: /Cancel/i });
    await cancelBtn.click();

    // Assert: Run status becomes cancelled
    const runStatus = page.locator('[data-testid="run-status"]');
    await expect(runStatus).toHaveText(/cancelled/i, { timeout: 10_000 });

    // Assert: Partial response is visible
    const llmResponseText = await page.locator('[data-testid="llm-response-text"]').innerText();
    expect(llmResponseText.length).toBeGreaterThan(0);
  });
});
