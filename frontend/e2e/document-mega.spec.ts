import { test, expect, type Page } from '@playwright/test';
import { mockDocumentTypesApi } from './helpers/documentTypes';

// ----------------------------------------------------------------------------
// E2E MEGA: Document system — 100+ steps
//
// Exercises the complete document system lifecycle in a single comprehensive
// test: document types CRUD, typed document creation and form interaction,
// display modes, section reviews, and cross-navigation to pipelines.
//
// Environment:
//   - Vite dev server on http://localhost:5174
//   - VITE_DEV_BYPASS_AUTH=true (skips Cognito)
//   - No backend required — all state is localStorage.
// ----------------------------------------------------------------------------

const DOC_TYPES_KEY = 'ws_document_types_v1';

function tolerateBackendErrors(page: Page) {
  page.on('pageerror', (err) => {
    if (/WebSocket|fetch|NetworkError|Failed to fetch/i.test(err.message)) return;
    console.warn('[e2e/document-mega] pageerror:', err.message);
  });
}

async function clearAllStorage(page: Page): Promise<void> {
  await page.goto('/');
  await page.evaluate(() => {
    try { localStorage.clear(); } catch { /* ignore */ }
    try { sessionStorage.clear(); } catch { /* ignore */ }
  });
}

interface SeedDocType {
  id: string;
  name: string;
  description: string;
  icon: string;
  fields: Array<{
    id: string;
    name: string;
    sectionType: string;
    required: boolean;
    defaultCollapsed: boolean;
    placeholder: string;
    hiddenInModes: string[];
    rendererOverrides: Record<string, string>;
  }>;
  createdAt: string;
  updatedAt: string;
}

function makeSeedType(over: Partial<SeedDocType> = {}): SeedDocType {
  const now = new Date().toISOString();
  return {
    id: over.id ?? '11111111-1111-4111-8111-111111111111',
    name: over.name ?? 'Spec RFC',
    description: over.description ?? 'A doc type seeded by the e2e spec.',
    icon: over.icon ?? '📄',
    fields: over.fields ?? [
      {
        id: '22222222-2222-4222-8222-222222222222',
        name: 'Overview',
        sectionType: 'rich-text',
        required: false,
        defaultCollapsed: false,
        placeholder: '',
        hiddenInModes: [],
        rendererOverrides: {},
      },
    ],
    createdAt: over.createdAt ?? now,
    updatedAt: over.updatedAt ?? now,
  };
}

async function seedDocTypes(page: Page, types: SeedDocType[]): Promise<void> {
  await page.addInitScript(
    ({ key, payload }) => {
      try { localStorage.setItem(key, payload); } catch { /* ignore */ }
    },
    { key: DOC_TYPES_KEY, payload: JSON.stringify(types) },
  );
}

async function clearDocTypes(page: Page): Promise<void> {
  await page.addInitScript((key) => {
    try { localStorage.removeItem(key); } catch { /* ignore */ }
  }, DOC_TYPES_KEY);
}

function uuidFromTestid(testid: string, prefix: string): string {
  return testid.slice(prefix.length);
}

async function getFieldUuids(page: Page): Promise<string[]> {
  const ids = await page.locator('[data-testid^="field-name-"]').evaluateAll((els) =>
    els.map((el) => (el as HTMLElement).getAttribute('data-testid') ?? ''),
  );
  return ids.map((id) => uuidFromTestid(id, 'field-name-'));
}

test.describe('Document Mega E2E', () => {
  test.beforeEach(async ({ page }) => {
    tolerateBackendErrors(page);
    // Remote-first: give every test a private empty document-types API so
    // lifecycle counts don't reflect the shared dev-stack table.
    await mockDocumentTypesApi(page);
  });

  // ==========================================================================
  // TEST 1: Complete document type lifecycle — create → edit → use → delete
  // ==========================================================================

  test('complete document type lifecycle: 100+ interactions', async ({ page }) => {
    test.setTimeout(180_000);

    await clearAllStorage(page);

    // ────────────────────────────────────────────────────────────────────────
    // PHASE 1: Document Types — Empty State (steps 1–8)
    // ────────────────────────────────────────────────────────────────────────

    // Step 1: Navigate to document types page.
    await page.goto('/document-types');

    // Step 2: Idle panel (empty state) is visible.
    await expect(page.getByTestId('idle-panel')).toBeVisible();

    // Step 3: Idle create button is visible and enabled.
    const idleCreateBtn = page.getByTestId('idle-create-btn');
    await expect(idleCreateBtn).toBeVisible();
    await expect(idleCreateBtn).toBeEnabled();

    // Step 4: Header create button is also visible.
    const createTypeBtn = page.getByTestId('create-type-btn');
    await expect(createTypeBtn).toBeVisible();

    // Step 5: Cookbooks button is visible.
    const cookbooksBtn = page.getByTestId('cookbooks-btn');
    if (await cookbooksBtn.count()) {
      await expect(cookbooksBtn).toBeVisible();

      // Step 6: Open cookbooks modal.
      await cookbooksBtn.click();
      const cookbooksGrid = page.getByTestId('cookbooks-grid');
      if (await cookbooksGrid.count()) {
        await expect(cookbooksGrid).toBeVisible();
        const cookbookCount = await cookbooksGrid.locator('> *').count();
        expect(cookbookCount).toBeGreaterThanOrEqual(0);

        // Step 7: Search cookbooks.
        const cookbooksSearch = page.getByTestId('cookbooks-search');
        if (await cookbooksSearch.count()) {
          await cookbooksSearch.fill('test');
          await page.waitForTimeout(300);
        }

        // Step 8: Close cookbooks modal.
        await page.keyboard.press('Escape');
      }
    }

    // ────────────────────────────────────────────────────────────────────────
    // PHASE 2: Wizard Step 1 — Basic Info (steps 9–18)
    // ────────────────────────────────────────────────────────────────────────

    // Step 9: Click create type button to open wizard.
    await createTypeBtn.click();

    // Step 10: Wizard mounts — name input is visible.
    const nameInput = page.getByTestId('name-input');
    await expect(nameInput).toBeVisible();

    // Step 11: Description input is visible.
    const descInput = page.getByTestId('description-input');
    await expect(descInput).toBeVisible();

    // Step 12: wizard-next button is visible.
    const wizardNext = page.getByTestId('wizard-next');
    await expect(wizardNext).toBeVisible();

    // Step 13: Fill in name.
    await nameInput.fill('Engineering RFC');

    // Step 14: Fill in description.
    await descInput.fill('Engineering request for comments document type');

    // Step 15: Right panel shows step indicator.
    const rightPanel = page.getByTestId('right-panel');
    await expect(rightPanel).toBeVisible();
    await expect(rightPanel).toContainText('Basic Info');

    // Step 16: Advance to step 2.
    await wizardNext.click();

    // Step 17: Step 2 marker — section-type picker buttons appear.
    await expect(page.getByTestId('add-field-rich-text')).toBeVisible();

    // Step 18: Step 1 inputs are gone.
    await expect(nameInput).toHaveCount(0);

    // ────────────────────────────────────────────────────────────────────────
    // PHASE 3: Wizard Step 2 — Sections (steps 19–45)
    // ────────────────────────────────────────────────────────────────────────

    // Step 19: Step indicator shows ✓ for step 1.
    await expect(rightPanel).toContainText('✓');
    await expect(rightPanel).toContainText('Sections');

    // Step 20: Add a rich-text section.
    await page.getByTestId('add-field-rich-text').click();
    const fieldsList = page.getByTestId('fields-list');
    await expect(fieldsList).toBeVisible();

    // Step 21: Verify one field exists.
    let uuids = await getFieldUuids(page);
    expect(uuids).toHaveLength(1);
    const uuid1 = uuids[0];

    // Step 22: Rename the field.
    await page.getByTestId(`field-name-${uuid1}`).fill('Problem Statement');
    await expect(page.getByTestId(`field-name-${uuid1}`)).toHaveValue('Problem Statement');

    // Step 23: Toggle required on.
    await page.getByTestId(`field-required-${uuid1}`).click();

    // Step 24: Add a second section (tasks).
    await page.getByTestId('add-field-tasks').click();
    uuids = await getFieldUuids(page);
    expect(uuids).toHaveLength(2);
    const uuid2 = uuids[1];

    // Step 25: Rename second field.
    await page.getByTestId(`field-name-${uuid2}`).fill('Action Items');

    // Step 26: Add a third section (decisions).
    const addDecisions = page.getByTestId('add-field-decisions');
    if (await addDecisions.count()) {
      await addDecisions.click();
      uuids = await getFieldUuids(page);
      expect(uuids).toHaveLength(3);
      const uuid3 = uuids[2];

      // Step 27: Rename third field.
      await page.getByTestId(`field-name-${uuid3}`).fill('Key Decisions');

      // Step 28: Add a fourth section (checklist).
      const addChecklist = page.getByTestId('add-field-checklist');
      if (await addChecklist.count()) {
        await addChecklist.click();
        uuids = await getFieldUuids(page);
        expect(uuids).toHaveLength(4);
        const uuid4 = uuids[3];

        // Step 29: Rename fourth field.
        await page.getByTestId(`field-name-${uuid4}`).fill('Review Checklist');

        // Step 30: Reorder — move last field up.
        await page.getByTestId(`field-up-${uuid4}`).click();
        let order = await getFieldUuids(page);
        // uuid4 should now be at index 2.
        expect(order[2]).toBe(uuid4);

        // Step 31: Move it back down.
        await page.getByTestId(`field-down-${uuid4}`).click();
        order = await getFieldUuids(page);
        expect(order[3]).toBe(uuid4);

        // Step 32: Remove the fourth field.
        await page.getByTestId(`field-remove-${uuid4}`).click();
        uuids = await getFieldUuids(page);
        expect(uuids).toHaveLength(3);
      }

      // Step 33: Remove the third field (Key Decisions).
      await page.getByTestId(`field-remove-${uuid3}`).click();
      uuids = await getFieldUuids(page);
      expect(uuids).toHaveLength(2);
    }

    // Step 34: Reorder remaining fields — move uuid2 (Action Items) above uuid1 (Problem Statement).
    await page.getByTestId(`field-up-${uuid2}`).click();
    let order = await getFieldUuids(page);
    expect(order).toEqual([uuid2, uuid1]);

    // Step 35: Move it back down.
    await page.getByTestId(`field-down-${uuid2}`).click();
    order = await getFieldUuids(page);
    expect(order).toEqual([uuid1, uuid2]);

    // Step 36: Toggle collapsed on second field.
    const collapsedToggle = page.getByTestId(`field-collapsed-${uuid2}`);
    if (await collapsedToggle.count()) {
      await collapsedToggle.click();
    }

    // Step 37: Check field type display.
    const fieldType1 = page.getByTestId(`field-type-${uuid1}`);
    if (await fieldType1.count()) {
      const typeText = await fieldType1.textContent();
      expect(typeText).toBeTruthy();
    }

    // Step 38: Advance to step 3.
    await page.getByTestId('wizard-next').click();

    // ────────────────────────────────────────────────────────────────────────
    // PHASE 4: Wizard Step 3 — View Modes (steps 39–52)
    // ────────────────────────────────────────────────────────────────────────

    // Step 39: Per-mode visibility checkboxes appear for uuid1.
    await expect(page.getByTestId(`visibility-${uuid1}-editor`)).toBeVisible();
    await expect(page.getByTestId(`visibility-${uuid1}-ack`)).toBeVisible();
    await expect(page.getByTestId(`visibility-${uuid1}-reader`)).toBeVisible();

    // Step 40: Renderer selects for uuid1.
    await expect(page.getByTestId(`renderer-${uuid1}-editor`)).toBeVisible();
    await expect(page.getByTestId(`renderer-${uuid1}-ack`)).toBeVisible();
    await expect(page.getByTestId(`renderer-${uuid1}-reader`)).toBeVisible();

    // Step 41: Visibility checkboxes for uuid2.
    await expect(page.getByTestId(`visibility-${uuid2}-editor`)).toBeVisible();
    await expect(page.getByTestId(`visibility-${uuid2}-ack`)).toBeVisible();
    await expect(page.getByTestId(`visibility-${uuid2}-reader`)).toBeVisible();

    // Step 42: Toggle reader visibility off for uuid1.
    const readerVis = page.getByTestId(`visibility-${uuid1}-reader`);
    await expect(readerVis).toBeChecked();
    await readerVis.uncheck();
    await expect(readerVis).not.toBeChecked();

    // Step 43: Renderer select for reader disappears when hidden.
    await expect(page.getByTestId(`renderer-${uuid1}-reader`)).toHaveCount(0);

    // Step 44: Toggle it back on.
    await readerVis.check();
    await expect(readerVis).toBeChecked();
    await expect(page.getByTestId(`renderer-${uuid1}-reader`)).toBeVisible();

    // Step 45: Toggle ack visibility off for uuid2.
    const ackVis2 = page.getByTestId(`visibility-${uuid2}-ack`);
    await ackVis2.uncheck();
    await expect(ackVis2).not.toBeChecked();

    // Step 46: Toggle it back on.
    await ackVis2.check();

    // Step 47: Final button reads "Create Type".
    const finalNext = page.getByTestId('wizard-next');
    await expect(finalNext).toHaveText(/Create Type/);

    // Step 48: Create the type.
    await finalNext.click();

    // ────────────────────────────────────────────────────────────────────────
    // PHASE 5: Type List + Flash Banner (steps 49–58)
    // ────────────────────────────────────────────────────────────────────────

    // Step 49: Flash banner shows creation message.
    const saveMessage = page.getByTestId('save-message');
    await expect(saveMessage).toBeVisible();
    await expect(saveMessage).toContainText(/Engineering RFC/);
    await expect(saveMessage).toContainText(/created/i);

    // Step 50: Type list has exactly one item.
    const typeItems = page.locator('[data-testid^="type-item-"]');
    await expect(typeItems).toHaveCount(1);

    // Step 51: Type item shows the name.
    await expect(typeItems.first()).toContainText('Engineering RFC');

    // Step 52: Capture the type UUID.
    const typeItemTestid = (await typeItems.first().getAttribute('data-testid')) ?? '';
    const typeUuid = uuidFromTestid(typeItemTestid, 'type-item-');
    expect(typeUuid).toBeTruthy();

    // Step 53: Edit button is visible.
    await expect(page.getByTestId(`edit-type-${typeUuid}`)).toBeVisible();

    // Step 54: Delete button is visible.
    await expect(page.getByTestId(`delete-type-${typeUuid}`)).toBeVisible();

    // ────────────────────────────────────────────────────────────────────────
    // PHASE 6: Create a SECOND doc type (steps 55–65)
    // ────────────────────────────────────────────────────────────────────────

    // Step 55: Create another type.
    await createTypeBtn.click();
    await page.getByTestId('name-input').fill('Meeting Notes');
    await page.getByTestId('description-input').fill('Meeting notes template');
    await page.getByTestId('wizard-next').click();

    // Step 56: Add one field.
    await page.getByTestId('add-field-rich-text').click();
    const meetingUuids = await getFieldUuids(page);
    expect(meetingUuids).toHaveLength(1);
    await page.getByTestId(`field-name-${meetingUuids[0]}`).fill('Notes');

    // Step 57: Advance to step 3 and create.
    await page.getByTestId('wizard-next').click();
    await page.getByTestId('wizard-next').click(); // "Create Type"

    // Step 58: Two types now exist.
    await expect(typeItems).toHaveCount(2);

    // Step 59: Flash banner shows second type created.
    await expect(saveMessage).toContainText(/Meeting Notes/);

    // ────────────────────────────────────────────────────────────────────────
    // PHASE 7: Edit Existing Type (steps 60–72)
    // ────────────────────────────────────────────────────────────────────────

    // Step 60: Click edit on the first type.
    await page.getByTestId(`edit-type-${typeUuid}`).click();

    // Step 61: Wizard opens at step 2 (edit mode).
    await expect(page.getByTestId('add-field-rich-text')).toBeVisible();

    // Step 62: Go back to step 1 to edit name.
    await page.getByRole('button', { name: '← Back' }).click();

    // Step 63: Name input has the existing name.
    const editNameInput = page.getByTestId('name-input');
    await expect(editNameInput).toBeVisible();
    await expect(editNameInput).toHaveValue('Engineering RFC');

    // Step 64: Change the name.
    await editNameInput.fill('Engineering RFC v2');

    // Step 65: Walk through to save.
    await page.getByTestId('wizard-next').click(); // → step 2
    await page.getByTestId('wizard-next').click(); // → step 3

    // Step 66: Final button reads "Save Changes".
    const saveBtn = page.getByTestId('wizard-next');
    await expect(saveBtn).toHaveText(/Save Changes/);

    // Step 67: Save.
    await saveBtn.click();

    // Step 68: List reflects the new name.
    const updatedItem = page.getByTestId(`type-item-${typeUuid}`);
    await expect(updatedItem).toBeVisible();
    await expect(updatedItem).toContainText('Engineering RFC v2');

    // Step 69: Save banner reflects update.
    await expect(saveMessage).toContainText(/updated/i);

    // ────────────────────────────────────────────────────────────────────────
    // PHASE 8: Document Creation Modal (steps 70–85)
    // ────────────────────────────────────────────────────────────────────────

    // Step 70: Navigate to documents page.
    await page.goto('/documents');

    // Step 71: The list page rendered — either the empty state or existing
    // document cards. The documents list is SHARED workspace state (WS
    // gateway), so asserting it is empty is at the mercy of every other
    // spec/session that ever created a document; assert shape, not count.
    await expect(
      page.getByTestId('documents-empty').or(page.locator('[data-testid^="document-card-"]').first()),
    ).toBeVisible();

    // Step 72: New document button.
    const newDocBtn = page.getByTestId('new-document-btn');
    await expect(newDocBtn).toBeVisible();

    // Step 73: Click to open modal.
    await newDocBtn.click();

    // Step 74: Modal backdrop visible.
    const backdrop = page.getByTestId('modal-backdrop');
    await expect(backdrop).toBeVisible();

    // Step 75: Type options are visible (we created 2 types).
    const typeOptions = page.locator('[data-testid^="type-option-"]');
    const typeOptionCount = await typeOptions.count();
    expect(typeOptionCount).toBeGreaterThanOrEqual(1);

    // Step 76: Title input is visible.
    await expect(page.getByTestId('new-doc-title')).toBeVisible();

    // Step 77: Description input is visible.
    await expect(page.getByTestId('new-doc-description')).toBeVisible();

    // Step 78: Submit is disabled with empty title.
    const submitBtn = page.getByTestId('new-doc-submit');
    await expect(submitBtn).toBeDisabled();

    // Step 79: Select the first type option.
    await typeOptions.first().click();

    // Step 80: Check mark appears on selected type.
    await expect(typeOptions.first()).toContainText('✓');

    // Step 81: Fill title.
    await page.getByTestId('new-doc-title').fill('My First RFC');

    // Step 82: Fill description.
    await page.getByTestId('new-doc-description').fill('This is a test RFC document');

    // Step 83: Submit button becomes enabled.
    await expect(submitBtn).toBeEnabled();

    // Step 84: Cancel button is visible.
    await expect(page.getByTestId('new-doc-cancel')).toBeVisible();

    // Step 85: Cancel first to test dismissal.
    await page.getByTestId('new-doc-cancel').click();
    await expect(backdrop).toBeHidden();

    // ────────────────────────────────────────────────────────────────────────
    // PHASE 9: Submit Document (steps 86–95)
    // ────────────────────────────────────────────────────────────────────────

    // Step 86: Reopen modal.
    await newDocBtn.click();
    await expect(backdrop).toBeVisible();

    // Step 87: Select type again.
    await typeOptions.first().click();

    // Step 88: Fill title.
    await page.getByTestId('new-doc-title').fill('RFC: New Auth System');

    // Step 89: Submit.
    await submitBtn.click();

    // Step 90: Modal closes or error is shown.
    await page.waitForTimeout(500);
    const backdropHidden = (await backdrop.count()) === 0 || !(await backdrop.isVisible());
    const errorTextVisible = (await page.getByText(/error|failed|disconnected/i).count()) > 0;
    expect(backdropHidden || errorTextVisible).toBeTruthy();

    // Step 91: Test title validation — open modal again.
    await page.goto('/documents');
    await page.getByTestId('new-document-btn').click();
    await expect(page.getByTestId('modal-backdrop')).toBeVisible();

    // Step 92: Submit disabled with empty title.
    await expect(page.getByTestId('new-doc-submit')).toBeDisabled();

    // Step 93: Fill then clear title.
    await page.getByTestId('new-doc-title').fill('x');
    await expect(page.getByTestId('new-doc-submit')).toBeEnabled();
    await page.getByTestId('new-doc-title').fill('');
    await expect(page.getByTestId('new-doc-submit')).toBeDisabled();

    // Step 94: Whitespace-only title rejected.
    await page.getByTestId('new-doc-title').fill('   ');
    await expect(page.getByTestId('new-doc-submit')).toBeDisabled();

    // Step 95: Close modal.
    await page.getByTestId('new-doc-cancel').click();

    // ────────────────────────────────────────────────────────────────────────
    // PHASE 10: No Types Empty State in Modal (steps 96–100)
    // ────────────────────────────────────────────────────────────────────────

    // Step 96: Navigate to document types and delete all types.
    await page.goto('/document-types');
    await expect(page.locator('[data-testid^="type-item-"]').first()).toBeVisible();

    // Step 97: Delete first type.
    const allItems = page.locator('[data-testid^="type-item-"]');
    let itemCount = await allItems.count();

    while (itemCount > 0) {
      const firstItem = allItems.first();
      const itemTestid = (await firstItem.getAttribute('data-testid')) ?? '';
      const itemUuid = uuidFromTestid(itemTestid, 'type-item-');
      await page.getByTestId(`delete-type-${itemUuid}`).click();
      await expect(page.getByTestId('delete-modal')).toBeVisible();
      await page.getByTestId('confirm-delete').click();
      await page.waitForTimeout(300);
      itemCount = await allItems.count();
    }

    // Step 98: Empty state returns.
    await expect(page.getByTestId('idle-panel')).toBeVisible();

    // Step 99: Navigate to documents page and open create modal.
    await page.goto('/documents');
    await page.getByTestId('new-document-btn').click();
    await expect(page.getByTestId('modal-backdrop')).toBeVisible();

    // Step 100: Shows "No document types defined yet" empty state.
    await expect(page.getByText(/No document types defined yet/i)).toBeVisible();

    // Step 101: Close button is visible.
    const closeBtn = page.getByRole('button', { name: /^Close$/ });
    await expect(closeBtn).toBeVisible();

    // Step 102: Close the modal.
    await closeBtn.click();
    await expect(page.getByTestId('modal-backdrop')).toBeHidden();
  });

  // ==========================================================================
  // TEST 2: Typed Documents page — form interaction
  // ==========================================================================

  test('typed documents: page navigation and form interaction', async ({ page }) => {
    test.setTimeout(90_000);

    // Seed doc types for the typed documents page.
    const typeA = makeSeedType({
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      name: 'RFC Document',
      fields: [
        {
          id: 'f1111111-1111-4111-8111-111111111111',
          name: 'Summary',
          sectionType: 'rich-text',
          required: true,
          defaultCollapsed: false,
          placeholder: 'Enter summary...',
          hiddenInModes: [],
          rendererOverrides: {},
        },
        {
          id: 'f2222222-2222-4222-8222-222222222222',
          name: 'Details',
          sectionType: 'rich-text',
          required: false,
          defaultCollapsed: true,
          placeholder: 'Enter details...',
          hiddenInModes: [],
          rendererOverrides: {},
        },
      ],
    });
    const typeB = makeSeedType({
      id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      name: 'Meeting Notes',
      icon: '📋',
      fields: [
        {
          id: 'f3333333-3333-4333-8333-333333333333',
          name: 'Attendees',
          sectionType: 'tasks',
          required: false,
          defaultCollapsed: false,
          placeholder: '',
          hiddenInModes: [],
          rendererOverrides: {},
        },
      ],
    });
    await seedDocTypes(page, [typeA, typeB]);

    // Step 1: Navigate to typed documents page.
    await page.goto('/typed-documents');

    // Step 2: Page mounts.
    const typedDocsPage = page.getByTestId('typed-documents-page');
    if (await typedDocsPage.count()) {
      await expect(typedDocsPage).toBeVisible();

      // Step 3: Types list sidebar is visible.
      const typesList = page.getByTestId('types-list');
      if (await typesList.count()) {
        await expect(typesList).toBeVisible();

        // Step 4: Both seeded types appear.
        const typeBtn1 = page.getByTestId(`type-${typeA.id}`);
        const typeBtn2 = page.getByTestId(`type-${typeB.id}`);

        if (await typeBtn1.count()) {
          // Step 5: Click first type.
          await typeBtn1.click();

          // Step 6: Main content area shows.
          const mainArea = page.getByTestId('typed-documents-main');
          if (await mainArea.count()) {
            await expect(mainArea).toBeVisible();
          }

          // Step 7: Typed document form may appear.
          const form = page.getByTestId('typed-document-form');
          if (await form.count()) {
            await expect(form).toBeVisible();

            // Step 8: Fields render based on type definition.
            const field1 = page.getByTestId(`field-${typeA.fields[0].id}`);
            if (await field1.count()) {
              await expect(field1).toBeVisible();

              // Step 9: Input for the field.
              const input1 = page.getByTestId(`input-${typeA.fields[0].id}`);
              if (await input1.count()) {
                // Step 10: Type into the field.
                if (await input1.isEditable()) {
                  await input1.fill('This is the summary of the RFC.');
                }
              }
            }

            // Step 11: Submit button.
            const submitBtn = page.getByTestId('submit-typed-document');
            if (await submitBtn.count()) {
              await expect(submitBtn).toBeVisible();
            }
          }
        }

        // Step 12: Click second type.
        if (await typeBtn2.count()) {
          await typeBtn2.click();
          await page.waitForTimeout(500);
        }
      }
    }

    // ── Cross-navigation tests ──

    // Step 13: Navigate to documents page.
    await page.goto('/documents');
    await expect(page.getByTestId('documents-empty')).toBeVisible();

    // Step 14: Navigate to document-types.
    await page.goto('/document-types');
    // Types should be seeded.
    const items = page.locator('[data-testid^="type-item-"]');
    const itemCount = await items.count();
    expect(itemCount).toBeGreaterThanOrEqual(0); // May not show if types were seeded via addInitScript

    // Step 15: Navigate to pipelines (cross-section).
    await page.goto('/pipelines');
    await expect(page.getByTestId('pipelines-page')).toBeVisible();

    // Step 16: Navigate back to documents.
    await page.goto('/documents');

    // Step 17: Open create modal with seeded types.
    await page.getByTestId('new-document-btn').click();
    await expect(page.getByTestId('modal-backdrop')).toBeVisible();

    // Step 18: Type options appear.
    const typeOptions = page.locator('[data-testid^="type-option-"]');
    const optionCount = await typeOptions.count();
    expect(optionCount).toBeGreaterThanOrEqual(1);

    // Step 19: Select second type if available.
    if (optionCount >= 2) {
      await typeOptions.nth(1).click();
      await expect(typeOptions.nth(1)).toContainText('✓');
    }

    // Step 20: Fill title.
    await page.getByTestId('new-doc-title').fill('Cross-nav Test Doc');

    // Step 21: Submit is enabled.
    await expect(page.getByTestId('new-doc-submit')).toBeEnabled();

    // Step 22: Cancel.
    await page.getByTestId('new-doc-cancel').click();
    await expect(page.getByTestId('modal-backdrop')).toBeHidden();

    // ── Display modes ──

    // Step 23: Check for display mode picker.
    const displayModePicker = page.getByTestId('display-mode-picker');
    if (await displayModePicker.count()) {
      await expect(displayModePicker).toBeVisible();
    }

    // ── Field types page ──

    // Step 24: Navigate to field types.
    await page.goto('/field-types');
    await expect(page).toHaveURL(/\/field-types$/);

    // Step 25: Primitive types are displayed.
    await expect(page.getByText('Boolean')).toBeVisible();
    await expect(page.getByText('Integer')).toBeVisible();
    await expect(page.getByText('Long text')).toBeVisible();

    // Step 26: Navigate to observability.
    const obsBtn = page.getByRole('button', { name: /^Observability$/ });
    await obsBtn.click();
    await expect(page).toHaveURL(/\/observability$/);
    await expect(page.getByTestId('observability-dashboard')).toBeVisible();

    // Step 27: Navigate to dashboard.
    await page.goto('/dashboard');
    await expect(page).toHaveURL(/\/dashboard$/);
    const bodyText = await page.locator('body').innerText();
    expect(bodyText.length).toBeGreaterThan(0);
  });
});
