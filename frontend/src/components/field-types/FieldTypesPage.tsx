// frontend/src/components/field-types/FieldTypesPage.tsx
//
// Admin page for managing custom data types.
// Data types define the primitive storage type a document section holds.
// Built-in renderer wrappers (Task List, Rich Text, etc.) are NOT shown here —
// those belong to Document Types. Only user-defined data types live here.
//
// State machine: idle → create → idle  |  idle → edit → idle
// Delete flows through a confirmation modal.
//
// ===========================================================================
// Why this file no longer draws its own controls
// ===========================================================================
//
// It used to be ~690 lines of `style={{…}}`: a `btn()` factory returning CSS
// objects, a hand-rolled portal for the delete confirmation, `<span>`s doing
// the work of `<label>`s, and a row that was a `<div onClick>`. Every one of
// those was also an accessibility defect, and they were the same defect twice
// over — the library components exist precisely because getting this right by
// hand, on every page, is not something anyone sustains:
//
//   * The custom-type rows were `<div onClick>`. Not focusable, no role, no
//     key handling. EDITING A CUSTOM DATA TYPE WAS UNREACHABLE FROM A
//     KEYBOARD — the only route to the form was a mouse click on a div. That
//     is the single worst thing that was wrong with this page.
//   * The three form controls were labelled by `<span style={labelStyle}>`
//     with no `htmlFor` and no `id`, so the accessible name of every one of
//     them was empty. A screen reader announced "edit text, blank".
//   * The delete confirmation was a bare portal: no `role="dialog"`, no
//     `aria-modal`, no focus move, no focus trap, no Escape. Tab walked
//     straight out of it into the page underneath.
//   * The row's delete control was labelled `title="Delete"` — a tooltip
//     standing in for an accessible name, and one that did not say WHICH type
//     it would delete. Ten rows, ten identical "Delete" buttons.
//   * "Data type created" was painted into a plain div, so it was never
//     announced. The only confirmation that a save had worked was visual.
//
// `FormField` (label + `htmlFor` + `aria-describedby` + `aria-invalid`
// wiring), `Modal` (dialog role, focus trap, Escape, focus restore), `Banner`
// (`role="status"` + `aria-live`) and `Button`/`IconButton` (real buttons with
// real names) each remove one of those by construction.

import { useState } from 'react';
import {
  Banner,
  Button,
  Checkbox,
  Chip,
  EmptyState,
  FormField,
  IconButton,
  Inline,
  Input,
  Modal,
  SectionLabel,
  Select,
  Stack,
  Table,
  TableBody,
  TableHead,
  TableRow,
  TableTd,
  TableTh,
  Textarea,
  VisuallyHidden,
} from '@connorhoehn/ui-components';
import { useCustomFieldTypes } from '../../hooks/useCustomFieldTypes';
import { getFieldTypes } from '../../renderers';
import type { CustomFieldType } from '../../types/fieldType';

// ---------------------------------------------------------------------------
// Primitive storage types — Drupal-style field type catalogue
// ---------------------------------------------------------------------------

interface PrimitiveStorageType {
  id: string;
  label: string;
  description: string;
  /** Renderer key to delegate to. null = no renderer yet (coming soon). */
  rendererBase: string | null;
}

const PRIMITIVE_STORAGE_TYPES: PrimitiveStorageType[] = [
  { id: 'boolean',               label: 'Boolean',               description: 'A true or false value.',                                    rendererBase: null },
  { id: 'decimal',               label: 'Decimal',               description: 'A decimal (fixed-point) number.',                           rendererBase: null },
  { id: 'float',                 label: 'Float',                 description: 'A floating-point number.',                                  rendererBase: null },
  { id: 'image',                 label: 'Image',                 description: 'An image file with optional alt text and caption.',          rendererBase: null },
  { id: 'integer',               label: 'Integer',               description: 'A whole number.',                                           rendererBase: null },
  { id: 'list_float',            label: 'List (float)',          description: 'An enumerated list of floating-point values.',               rendererBase: null },
  { id: 'list_integer',          label: 'List (integer)',        description: 'An enumerated list of integer values.',                      rendererBase: null },
  { id: 'list_text',             label: 'List (text)',           description: 'An enumerated list of plain-text values.',                   rendererBase: 'checklist' },
  { id: 'long_text',             label: 'Long text',             description: 'Multi-line plain text.',                                    rendererBase: 'rich-text' },
  { id: 'long_text_and_summary', label: 'Long text and summary', description: 'Formatted text with an optional teaser/summary.',           rendererBase: 'rich-text' },
  { id: 'term_reference',        label: 'Term reference',        description: 'A reference to a controlled-vocabulary taxonomy term.',      rendererBase: null },
  { id: 'text',                  label: 'Text',                  description: 'Short plain text, single line.',                            rendererBase: 'rich-text' },
];

const AVAILABLE = PRIMITIVE_STORAGE_TYPES.filter(p => p.rendererBase !== null);
const COMING_SOON = PRIMITIVE_STORAGE_TYPES.filter(p => p.rendererBase === null);

/**
 * The catalogue as `Select` wants it.
 *
 * The unavailable types are `disabled` options rather than an absent group,
 * which is deliberate: "Float is coming" is information, and a picker that
 * silently omits two thirds of the catalogue reads as a shorter catalogue.
 * `disabled` is honest to both the eye and the accessibility tree.
 */
const STORAGE_TYPE_GROUPS = [
  { label: 'Available now', options: AVAILABLE.map(p => ({ value: p.id, label: p.label })) },
  { label: 'Coming soon', options: COMING_SOON.map(p => ({ value: p.id, label: p.label, disabled: true })) },
];

// ---------------------------------------------------------------------------
// Step indicator
// ---------------------------------------------------------------------------

const STEP_LABELS = ['Storage type', 'Display'] as const;

/**
 * Which of the two steps you are on.
 *
 * The visual version of this was a row of coloured circles: step state was
 * carried entirely by fill colour, a tick glyph and font weight, none of which
 * survives into the accessibility tree. The chips carry the same information
 * as words, and the hidden line states the position outright — because "1.
 * Storage type" does not by itself say which one you are looking at.
 */
function StepIndicator({ step }: { step: 1 | 2 }) {
  return (
    <div className="mb-7">
      <VisuallyHidden>{`Step ${step} of 2: ${STEP_LABELS[step - 1]}`}</VisuallyHidden>
      <Inline gap="sm" align="center" aria-hidden="true">
        {STEP_LABELS.map((label, i) => {
          const n = (i + 1) as 1 | 2;
          return (
            <Chip
              key={label}
              size="sm"
              tone={n < step ? 'success' : n === step ? 'info' : 'neutral'}
            >
              {n < step ? '✓' : n}. {label}
            </Chip>
          );
        })}
      </Inline>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Step 1 — Label + Storage type
// ---------------------------------------------------------------------------

function Step1({
  name, setName,
  description, setDescription,
  primitiveType, setPrimitiveType,
  nameError,
}: {
  name: string; setName: (v: string) => void;
  description: string; setDescription: (v: string) => void;
  primitiveType: string; setPrimitiveType: (v: string) => void;
  nameError: string;
}) {
  const selected = PRIMITIVE_STORAGE_TYPES.find(p => p.id === primitiveType);

  return (
    <Stack gap="lg">
      {/* `error` does two things at once here that the old markup did neither
          of: it associates the message with the input through
          `aria-describedby`, and it sets `aria-invalid`. The message used to be
          a red div floating next to a control it had no relationship with. */}
      <FormField label="Label" required error={nameError || undefined}>
        {(wiring) => (
          <Input
            {...wiring}
            data-testid="name-input"
            value={name}
            onChange={e => setName(e.target.value)}
            placeholder="e.g. Article title, Publication date, Author bio…"
            maxLength={80}
            autoFocus
          />
        )}
      </FormField>

      <FormField label="Description" hint="Optional — describe when and how this field is used">
        {(wiring) => (
          <Textarea
            {...wiring}
            data-testid="description-input"
            value={description}
            onChange={e => setDescription(e.target.value)}
            rows={3}
            maxLength={300}
          />
        )}
      </FormField>

      <FormField label="Field type" hint="What kind of data this field stores">
        {(wiring) => (
          <Select
            {...wiring}
            data-testid="primitive-type-select"
            value={primitiveType}
            onChange={e => setPrimitiveType(e.target.value)}
            placeholder="Select a field type"
            options={[]}
            groups={STORAGE_TYPE_GROUPS}
          />
        )}
      </FormField>

      {selected && (
        <Banner variant="info" data-testid="storage-type-description">
          <strong>{selected.label}</strong> — {selected.description}
          {selected.rendererBase && ` · renders with: ${selected.rendererBase}`}
        </Banner>
      )}
    </Stack>
  );
}

// ---------------------------------------------------------------------------
// Step 2 — Display (visibility + formatter per view mode)
// ---------------------------------------------------------------------------

const VIEW_MODES = [
  { key: 'editor', label: 'Editor' },
  { key: 'ack',    label: 'Review' },
  { key: 'reader', label: 'Read'   },
] as const;

// Minimal renderer key catalogue for each view mode, keyed by rendererBase
const RENDERER_KEYS: Record<string, Record<string, string[]>> = {
  'rich-text': {
    editor: ['rich-text:editor'],
    ack:    ['rich-text:ack'],
    reader: ['rich-text:reader'],
  },
  'checklist': {
    editor: ['checklist:editor'],
    ack:    ['checklist:ack'],
    reader: ['checklist:reader'],
  },
};

const RENDERER_LABELS: Record<string, string> = {
  'rich-text:editor': 'Rich Text Editor',
  'rich-text:ack':    'Rich Text Review',
  'rich-text:reader': 'Rich Text Reader',
  'checklist:editor': 'Checklist Editor',
  'checklist:ack':    'Checklist Review',
  'checklist:reader': 'Checklist Reader',
};

function Step2({
  name,
  primitiveType,
  formatters, setFormatters,
  visibility, setVisibility,
}: {
  name: string;
  primitiveType: string;
  formatters: Record<string, string>; setFormatters: (v: Record<string, string>) => void;
  visibility: Record<string, boolean>; setVisibility: (v: Record<string, boolean>) => void;
}) {
  const prim = PRIMITIVE_STORAGE_TYPES.find(p => p.id === primitiveType);
  const fieldLabel = name.trim() || prim?.label || 'Field';
  const rendererKeys = prim?.rendererBase ? RENDERER_KEYS[prim.rendererBase] ?? {} : {};

  return (
    <Stack gap="sm">
      <p className="m-0 mb-4 text-[13px] text-text-secondary">
        Configure which view modes this field appears in and which renderer to use.
      </p>

      {/* A real table, because this is a real table: one field crossed with
          three view modes. It was a CSS grid of divs, so the column a control
          belonged to was conveyed by horizontal position and nothing else —
          which is exactly the information a screen reader cannot recover. The
          `<th scope>` pairs put "Review" back on the checkbox in that column. */}
      <div className="overflow-x-auto rounded-lg border border-border">
        <Table aria-label="Where this field appears">
          <TableHead>
            <TableRow>
              <TableTh scope="col" className="py-2">Field</TableTh>
              {VIEW_MODES.map(m => (
                <TableTh key={m.key} scope="col" className="py-2">{m.label}</TableTh>
              ))}
            </TableRow>
          </TableHead>
          <TableBody>
            <TableRow>
              <TableTh scope="row" className="py-3 align-top">
                <div className="font-semibold text-text-primary normal-case">{fieldLabel}</div>
                <div className="mt-0.5 text-[11px] font-normal normal-case text-text-tertiary">
                  {prim?.label ?? primitiveType}
                </div>
              </TableTh>
              {VIEW_MODES.map(m => {
                const options = rendererKeys[m.key] ?? [];
                const isVisible = visibility[m.key] ?? true;
                return (
                  <TableTd key={m.key} className="py-3 align-top">
                    <Stack gap="sm">
                      {/* `Checkbox` renders no <label> of its own, so the name
                          has to be supplied — and it has to name the COLUMN,
                          or three checkboxes all announce "Visible". */}
                      <Inline gap="xs" align="center">
                        <Checkbox
                          data-testid={`visible-${m.key}`}
                          aria-label={`Visible in ${m.label}`}
                          checked={isVisible}
                          onChange={(checked) => setVisibility({ ...visibility, [m.key]: checked })}
                        />
                        <span className="text-[13px] text-text-primary">Visible</span>
                      </Inline>
                      {isVisible && options.length > 0 && (
                        <Select
                          size="sm"
                          aria-label={`${m.label} renderer`}
                          data-testid={`renderer-${m.key}`}
                          value={formatters[m.key] ?? options[0]}
                          onChange={e => setFormatters({ ...formatters, [m.key]: e.target.value })}
                          options={options.map(key => ({ value: key, label: RENDERER_LABELS[key] ?? key }))}
                        />
                      )}
                      {isVisible && options.length === 0 && (
                        <span className="text-xs italic text-text-tertiary">Default</span>
                      )}
                    </Stack>
                  </TableTd>
                );
              })}
            </TableRow>
          </TableBody>
        </Table>
      </div>
    </Stack>
  );
}

// ---------------------------------------------------------------------------
// Data type form — 2-step
// ---------------------------------------------------------------------------

interface DataTypeFormProps {
  initial?: CustomFieldType;
  onSave: (draft: Omit<CustomFieldType, 'id' | 'createdAt' | 'updatedAt'>) => void;
  onCancel: () => void;
}

function DataTypeForm({ initial, onSave, onCancel }: DataTypeFormProps) {
  const [step, setStep] = useState<1 | 2>(1);
  const [name, setName] = useState(initial?.name ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [primitiveType, setPrimitiveType] = useState(initial?.primitiveType ?? '');
  const [nameError, setNameError] = useState('');

  const prim = PRIMITIVE_STORAGE_TYPES.find(p => p.id === primitiveType);
  const rendererKeys = prim?.rendererBase ? RENDERER_KEYS[prim.rendererBase] ?? {} : {};

  const [formatters, setFormatters] = useState<Record<string, string>>(() => ({
    editor: (rendererKeys['editor'] ?? [])[0] ?? '',
    ack:    (rendererKeys['ack']    ?? [])[0] ?? '',
    reader: (rendererKeys['reader'] ?? [])[0] ?? '',
  }));
  const [visibility, setVisibility] = useState<Record<string, boolean>>({
    editor: true, ack: true, reader: true,
  });

  const canNext = !!primitiveType && !!prim?.rendererBase;

  const handleNext = () => {
    if (!name.trim()) { setNameError('Label is required'); return; }
    if (!primitiveType) { setNameError('Please select a field type'); return; }
    setNameError('');
    setStep(2);
  };

  const handleSave = () => {
    const baseType = prim?.rendererBase ?? 'rich-text';
    onSave({
      name: name.trim(),
      icon: '',
      description: description.trim(),
      primitiveType,
      baseType,
    });
  };

  return (
    <div>
      <StepIndicator step={step} />

      {step === 1 && (
        <Step1
          name={name} setName={v => { setName(v); if (v.trim()) setNameError(''); }}
          description={description} setDescription={setDescription}
          primitiveType={primitiveType} setPrimitiveType={setPrimitiveType}
          nameError={nameError}
        />
      )}

      {step === 2 && (
        <Step2
          name={name}
          primitiveType={primitiveType}
          formatters={formatters} setFormatters={setFormatters}
          visibility={visibility} setVisibility={setVisibility}
        />
      )}

      <Inline
        justify="between"
        align="center"
        className="mt-5 border-t border-border pt-5"
      >
        <Button variant="ghost" onClick={onCancel}>Cancel</Button>
        <Inline gap="sm">
          {step === 2 && (
            <Button variant="secondary" onClick={() => setStep(1)}>← Back</Button>
          )}
          {step === 1 ? (
            <Button
              data-testid="next-button"
              variant="primary"
              onClick={handleNext}
              disabled={!canNext}
            >
              Next →
            </Button>
          ) : (
            <Button data-testid="save-button" variant="primary" onClick={handleSave}>
              {initial ? 'Save Changes' : 'Create Data Type'}
            </Button>
          )}
        </Inline>
      </Inline>
    </div>
  );
}

// ---------------------------------------------------------------------------
// List item
// ---------------------------------------------------------------------------

/**
 * One custom data type in the sidebar.
 *
 * The row is two SIBLING buttons, not a button inside a clickable row. A
 * `<div onClick>` wrapping a delete button is unreachable by keyboard; nesting
 * a button inside a button is invalid HTML and browsers resolve it by
 * discarding one of them. Two siblings in an `Inline` is the shape that both
 * works and validates.
 *
 * `aria-current` carries the selection, because the visual signal — a tinted
 * background and a coloured left edge — is colour alone.
 */
function TypeListItem({
  label, primitiveLabel, active, onSelect, onDelete,
}: {
  label: string; primitiveLabel: string;
  active: boolean;
  onSelect: () => void; onDelete: () => void;
}) {
  return (
    <Inline
      gap="xs"
      align="center"
      wrap={false}
      className={[
        'rounded-md border-l-[3px] pr-1',
        active ? 'border-l-primary bg-accent-bg' : 'border-l-transparent',
      ].join(' ')}
    >
      <Button
        variant="ghost"
        size="sm"
        aria-current={active ? 'true' : undefined}
        onClick={onSelect}
        className="min-w-0 flex-1 border-0 bg-transparent px-2.5 py-1.5 text-left font-normal hover:bg-surface-hover"
      >
        <span className="block truncate text-[13px] font-semibold text-text-primary">
          {label}
        </span>
        <span className="block truncate text-[11px] text-text-tertiary">
          {primitiveLabel}
        </span>
      </Button>
      {/* Named for the row it is on. Ten rows used to give ten controls whose
          only name was the `title="Delete"` tooltip, so a screen reader user
          picking one from a list of buttons could not tell which type they
          were about to remove. */}
      <IconButton
        aria-label={`Delete ${label}`}
        variant="danger"
        size="sm"
        onClick={onDelete}
      >
        &#215;
      </IconButton>
    </Inline>
  );
}

// ---------------------------------------------------------------------------
// Main page
// ---------------------------------------------------------------------------

type Mode = 'idle' | 'create' | 'edit';

export default function FieldTypesPage() {
  const { types: customTypes, createType, updateType, deleteType } = useCustomFieldTypes();
  // Registered in code at import time, so this is stable for the life of the
  // page — no state, no effect. Sorted by label because the registration order
  // is an implementation detail of the barrel.
  const builtinTypes = getFieldTypes().slice().sort((a, b) => a.label.localeCompare(b.label));
  const [mode, setMode] = useState<Mode>('idle');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [saveMessage, setSaveMessage] = useState<{ text: string; key: number } | null>(null);

  const editingType = editingId ? customTypes.find(t => t.id === editingId) : undefined;
  const confirmDeleteType = confirmDeleteId ? customTypes.find(t => t.id === confirmDeleteId) : undefined;

  const flashSave = (text: string) => setSaveMessage({ text, key: Date.now() });

  const handleSave = (draft: Omit<CustomFieldType, 'id' | 'createdAt' | 'updatedAt'>) => {
    if (mode === 'create') {
      createType(draft);
      flashSave('Data type created');
    } else if (mode === 'edit' && editingId) {
      updateType(editingId, draft);
      flashSave('Changes saved');
    }
    setMode('idle');
    setEditingId(null);
  };

  const handleDelete = (id: string) => {
    deleteType(id);
    setConfirmDeleteId(null);
    if (editingId === id) { setMode('idle'); setEditingId(null); }
  };

  const primLabel = (t: CustomFieldType) => {
    return PRIMITIVE_STORAGE_TYPES.find(p => p.id === t.primitiveType)?.label ?? t.baseType;
  };

  return (
    <div className="relative flex h-full min-h-0">

      {/* Left sidebar */}
      <div className="flex w-[264px] shrink-0 flex-col overflow-y-auto border-r border-border bg-surface-inset">
        <Inline justify="between" align="center" className="px-3.5 pb-2.5 pt-4">
          <SectionLabel as="h2">Data Types</SectionLabel>
          <Button
            data-testid="new-data-type-button"
            variant="primary"
            size="sm"
            onClick={() => { setMode('create'); setEditingId(null); }}
          >
            + New
          </Button>
        </Inline>

        <div className="flex-1 overflow-y-auto px-2 py-1">
          {/* The built-ins, listed rather than only described.
              This page's own body copy promises "Text, Long text, Integer,
              Boolean, and more" and the sidebar showed none of them — the list
              held CUSTOM types only, so a new account read a paragraph about
              types it could not see and an empty list underneath. They are
              read-only: a built-in is defined in code, and offering Delete on
              one would be a control that cannot work. */}
          <SectionLabel as="h3" data-testid="builtin-types-heading" className="px-3 pb-1 pt-2">
            Built in
          </SectionLabel>
          {builtinTypes.map(ft => (
            <div
              key={ft.type}
              data-testid={`builtin-type-${ft.type}`}
              className="px-3 py-1.5"
            >
              <Inline gap="xs" align="center" wrap={false}>
                <span aria-hidden="true" className="text-sm">{ft.icon}</span>
                <span className="text-[13px] text-text-secondary">{ft.label}</span>
              </Inline>
              {/* The description used to live in a `title` on a non-interactive
                  div — a tooltip that never opens for a keyboard user and that
                  most screen readers do not announce on a plain div at all.
                  Rendering it makes it available to everyone. */}
              <div className="text-[11px] leading-snug text-text-tertiary">
                {ft.description}
              </div>
            </div>
          ))}

          <SectionLabel as="h3" className="px-3 pb-1 pt-3.5">Custom</SectionLabel>
          {customTypes.length === 0 ? (
            <div className="p-3 text-center text-xs text-text-tertiary">
              No custom data types yet.
            </div>
          ) : (
            <Stack gap="xs">
              {customTypes.map(t => (
                <TypeListItem
                  key={t.id}
                  label={t.name}
                  primitiveLabel={primLabel(t)}
                  active={editingId === t.id}
                  onSelect={() => { setMode('edit'); setEditingId(t.id); }}
                  onDelete={() => setConfirmDeleteId(t.id)}
                />
              ))}
            </Stack>
          )}
        </div>

        {/* Save feedback. `Banner` carries `role="status"` and `aria-live`, so
            this is now announced instead of being a green rectangle that only
            a sighted reader ever learns about. */}
        {saveMessage && (
          <Banner key={saveMessage.key} variant="success" data-testid="save-banner">
            {saveMessage.text}
          </Banner>
        )}
      </div>

      {/* Right panel */}
      <div className="min-w-0 flex-1 overflow-y-auto">
        {mode === 'idle' && (
          <EmptyState
            testId="field-types-idle"
            title="Data Types"
            body={
              'Data types define the primitive storage type a document section holds — Text, ' +
              'Long text, Integer, Boolean, and more. Create custom types to give sections ' +
              'distinct labels and display configuration.'
            }
            actionLabel="+ New Data Type"
            actionTestId="new-data-type-empty-btn"
            onAction={() => setMode('create')}
          />
        )}

        {(mode === 'create' || mode === 'edit') && (
          <div className="px-8 py-7">
            <h2 className="m-0 mb-6 text-lg font-bold text-text-primary">
              {mode === 'create' ? 'New Data Type' : `Edit: ${editingType?.name ?? ''}`}
            </h2>
            <DataTypeForm
              key={editingId ?? 'new'}
              initial={editingType}
              onSave={handleSave}
              onCancel={() => { setMode('idle'); setEditingId(null); }}
            />
          </div>
        )}
      </div>

      {/* `Modal` brings the dialog role, `aria-modal`, the focus move on open,
          the Tab/Shift+Tab trap, Escape-to-close and focus restore to the
          control that opened it. The portal this replaced had none of them:
          Tab walked out of the confirmation and into the page behind it, and
          Escape did nothing at all. */}
      <Modal
        open={confirmDeleteType !== undefined}
        onClose={() => setConfirmDeleteId(null)}
        title="Delete data type?"
        backdropTestId="delete-modal"
        maxWidth={420}
        footer={
          <>
            <Button
              data-testid="cancel-delete"
              variant="secondary"
              onClick={() => setConfirmDeleteId(null)}
            >
              Cancel
            </Button>
            <Button
              data-testid="confirm-delete"
              variant="danger-solid"
              onClick={() => confirmDeleteType && handleDelete(confirmDeleteType.id)}
            >
              Delete
            </Button>
          </>
        }
      >
        <p className="m-0 text-[13px] text-text-secondary">
          <strong>{confirmDeleteType?.name}</strong> will be removed. Document types that
          reference it will keep their existing sections, but this type won&rsquo;t appear in
          the picker for new sections.
        </p>
      </Modal>
    </div>
  );
}
