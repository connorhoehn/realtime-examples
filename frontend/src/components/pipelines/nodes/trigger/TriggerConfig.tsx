// frontend/src/components/pipelines/nodes/trigger/TriggerConfig.tsx
//
// Config panel for Trigger nodes. See PIPELINES_PLAN.md §18.10.
//
// Fields rendered are conditional on `triggerType`:
//   document.*  → document type dropdown (from localStorage `ws_document_types_v1`)
//   schedule    → cron input + placeholder "Next fires" preview
//   webhook     → path input + read-only full-URL preview

import { useContext, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { Button, FormField, Input, Select, Stack, Inline } from '@connorhoehn/ui-components';
import type { TriggerNodeData, TriggerType } from '../../../../types/pipeline';
import { parseCron, nextFires } from '../../cron/cronUtils';
import { useToast } from '../../../shared/ToastProvider';
import { PipelineEditorContext } from '../../context/PipelineEditorContext';

// Webhook path constraint — must mirror the regex enforced by the platform-api
// route at /hooks/pipeline/:path. Out of sync = users see a green URL the
// server rejects with 400. Update both sides together.
const WEBHOOK_PATH_RE = /^[a-zA-Z0-9_-]{1,64}$/;

// Public webhook host — defaulted to the local platform-api so dev environments
// without VITE_PLATFORM_API_URL still produce an invokable preview URL.
// Port 13001 matches Tiltfile HOST_PORT_PLATFORM_API.
const PLATFORM_API_URL =
  (import.meta.env as Record<string, string>).VITE_PLATFORM_API_URL ??
  'http://localhost:13001';

export interface TriggerConfigProps {
  data: TriggerNodeData;
  onChange: (patch: Partial<TriggerNodeData>) => void;
}

// Minimal localStorage document-type shape (null-safe, read-only).
interface StoredDocType { id: string; name: string }

function readDocTypes(): StoredDocType[] {
  try {
    const raw = localStorage.getItem('ws_document_types_v1');
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((x): x is Record<string, unknown> => typeof x === 'object' && x !== null)
      .filter(x => typeof x.id === 'string' && typeof x.name === 'string')
      .map(x => ({ id: x.id as string, name: x.name as string }));
  } catch {
    return [];
  }
}

/**
 * What each trigger actually does, said under the control that selects it.
 *
 * The select named six things and explained none of them: "Document finalize"
 * and "Document submit" are different events on different documents with
 * different payloads, and nothing on the panel said which. Whoever is reading
 * this panel is usually reading a pipeline an agent wrote, and the first
 * question about someone else's pipeline is when it runs.
 *
 * Each line says what fires it and what it puts in the run context, because
 * the second question is what the steps downstream get to work with.
 */
const TRIGGER_TYPE_HELP: Record<TriggerType, string> = {
  manual:
    'Fires only when someone presses Run, here or on the pipelines list. Nothing starts it on its own. The run context carries just the trigger itself.',
  platform:
    'Started by the platform, not from here: a chat command, an action somewhere in the app, or a preceding pipeline handing off. What starts it lives in the code that starts it, so there is nothing to configure — the name above says which event it is. Context carries whatever that caller passed.',
  'document.finalize':
    'Fires when a document of the chosen type is marked final — the end of its editing life, not each save. Context carries the document and who finalised it.',
  'document.submit':
    'Fires when a document of the chosen type is submitted for review, which can happen more than once if it is sent back. Context carries the document and the submitter.',
  'document.comment':
    'Fires on every comment added to a document of the chosen type, so a busy document starts many runs. Context carries the comment and the document it is on.',
  schedule:
    'Fires on a cron expression, whether or not anyone is watching. Context carries only the scheduled time — a scheduled pipeline has to find its own input.',
  webhook:
    'Fires when something POSTs to the path below. Anything holding the URL can start this pipeline, so treat the path as a secret. Context carries the request body.',
};

const TRIGGER_TYPE_OPTIONS: Array<{ value: TriggerType; label: string }> = [
  { value: 'manual',            label: 'Manual' },
  { value: 'platform',          label: 'Started by the platform' },
  { value: 'document.finalize', label: 'Document finalize' },
  { value: 'document.submit',   label: 'Document submit' },
  { value: 'document.comment',  label: 'Document comment' },
  { value: 'schedule',          label: 'Schedule' },
  { value: 'webhook',           label: 'Webhook' },
];

// Preview strip — the dashed-border box used for the cron "next fires" list,
// the webhook URL preview, and the signing-secret reveal. Same shape in all
// three, so it lives once here instead of three duplicated className strings.
function PreviewBox({ children, mono = true }: { children: ReactNode; mono?: boolean }) {
  return (
    <div
      className={
        'mt-2 rounded-md border border-dashed border-border bg-surface-inset px-2 py-2 text-[11px] text-text-tertiary' +
        (mono ? ' font-mono' : '')
      }
    >
      {children}
    </div>
  );
}

export default function TriggerConfig({ data, onChange }: TriggerConfigProps) {
  const { toast } = useToast();
  // Secret is server-minted and lives on `triggerBinding`, not on the node
  // data — but the editor context owns the live definition so we can pull it
  // out for the reveal/copy interaction. `null` context is gracefully
  // tolerated (storybook, tests, etc.) so this component still renders
  // outside an editor provider.
  const editor = useContext(PipelineEditorContext);
  const webhookSecret = editor?.definition?.triggerBinding?.webhookSecret;
  const [secretRevealed, setSecretRevealed] = useState(false);
  const isDoc = data.triggerType.startsWith('document.');
  const docTypes = useMemo(() => (isDoc ? readDocTypes() : []), [isDoc]);

  const docTypeMissing = isDoc && !data.documentTypeId;
  const scheduleMissing = data.triggerType === 'schedule' && !data.schedule;
  const webhookMissing  = data.triggerType === 'webhook'  && !data.webhookPath;

  // Webhook path validity (only meaningful when triggerType === 'webhook' and
  // a non-empty value is set). Empty path → show the "set a path" hint;
  // invalid path → show the red regex hint; valid path → show the full URL.
  const webhookPathRaw = data.webhookPath ?? '';
  const webhookPathInvalid =
    data.triggerType === 'webhook' &&
    webhookPathRaw.length > 0 &&
    !WEBHOOK_PATH_RE.test(webhookPathRaw);
  const webhookFullUrl =
    data.triggerType === 'webhook' && WEBHOOK_PATH_RE.test(webhookPathRaw)
      ? `${PLATFORM_API_URL}/hooks/pipeline/${webhookPathRaw}`
      : null;

  const onCopyWebhookUrl = () => {
    if (!webhookFullUrl) return;
    void navigator.clipboard
      .writeText(webhookFullUrl)
      .then(() => toast('Webhook URL copied', { type: 'success' }))
      .catch(() => toast('Could not copy webhook URL', { type: 'error' }));
  };

  const onCopyWebhookSecret = () => {
    if (!webhookSecret) return;
    void navigator.clipboard
      .writeText(webhookSecret)
      .then(() => toast('Webhook secret copied', { type: 'success' }))
      .catch(() => toast('Could not copy webhook secret', { type: 'error' }));
  };

  // Schedule preview — parse the cron and compute the next 3 fires.
  const cronExpr = data.triggerType === 'schedule' ? (data.schedule ?? '') : '';
  const parsedCron = useMemo(
    () => (cronExpr ? parseCron(cronExpr) : null),
    [cronExpr],
  );
  const upcomingFires = useMemo(() => {
    if (!parsedCron) return [];
    return nextFires(parsedCron, new Date(), 3);
  }, [parsedCron]);
  const cronInvalid = data.triggerType === 'schedule' && !!cronExpr && !parsedCron;

  const eventLabel =
    data.triggerType === 'document.finalize' ? 'On finalize' :
    data.triggerType === 'document.submit'   ? 'On submit for review' :
    data.triggerType === 'document.comment'  ? 'On comment added' : '';

  // What the pipeline's author said actually starts this run.
  //
  // `triggerType` is a coarse enum with no value for "the platform starts this
  // one", so the pipelines that ARE started that way carry the nearest
  // placeholder and put the real answer in the node's label — "Suggestion
  // reviewed", "/doc command", "Recording ready". Without this the pane picked
  // the placeholder's explanation and contradicted the label sitting on the
  // node: "nothing starts it on its own", on a pipeline that runs every time
  // somebody accepts a suggestion.
  const authoredLabel =
    typeof (data as { label?: unknown }).label === 'string'
      ? ((data as { label?: string }).label ?? '').trim()
      : '';

  return (
    <Stack gap="md" className="px-4 py-3">
      {authoredLabel && (
        <div data-testid="trigger-authored-label">
          <FormField
            label="Starts on"
            hint={
              data.triggerType !== 'platform'
                // Only an approximation when the type below is standing in for
                // something it cannot express. A `platform` trigger is not — it
                // says exactly who starts this, and the label says which event.
                ? 'How this pipeline is started, as its author described it. The type below is the closest the executor has to that.'
                : 'How this pipeline is started, as its author described it.'
            }
          >
            {(wiring) => (
              // Not an <input> — its value is display-only, and a real
              // control's `value` attribute is invisible to `textContent`
              // (see triggerAuthoredLabel.test.tsx, which asserts on the
              // rendered text). Styled to match Input's read-only look.
              <div
                id={wiring.id}
                aria-describedby={wiring['aria-describedby']}
                className="flex h-9 w-full items-center rounded-md border border-border-emphasis bg-surface-panel px-2.5 text-[13px] text-text-primary"
              >
                {authoredLabel}
              </div>
            )}
          </FormField>
        </div>
      )}

      {/* Trigger type */}
      <div>
        <FormField label="Trigger type" required>
          {(wiring) => (
            <Select
              {...wiring}
              value={data.triggerType}
              onChange={(e) => onChange({ triggerType: e.target.value as TriggerType })}
              options={TRIGGER_TYPE_OPTIONS}
            />
          )}
        </FormField>
        {/*
          FormField's built-in hint has no `data-testid` hook, and the trigger
          copy test (triggerAuthoredLabel.test.tsx) asserts on this element's
          content specifically — kept as a standalone element styled to match
          FormField's own hint (text-[11px] text-neutral) rather than losing
          the testid.
        */}
        <div className="mt-1 text-[11px] text-neutral" data-testid="trigger-type-help">
          {TRIGGER_TYPE_HELP[data.triggerType]}
        </div>
      </div>

      {/* Document type (when document.*) */}
      {isDoc && (
        <div>
          <FormField
            label="Document type"
            required
            error={docTypeMissing ? 'Select a document type.' : undefined}
            hint={docTypeMissing ? undefined : 'Which document type should trigger this pipeline.'}
          >
            {(wiring) => (
              <Select
                {...wiring}
                invalid={docTypeMissing}
                value={data.documentTypeId ?? ''}
                onChange={(e) => onChange({ documentTypeId: e.target.value || undefined })}
                placeholder="— select a document type —"
                options={docTypes.map(dt => ({ value: dt.id, label: dt.name }))}
              />
            )}
          </FormField>
          {eventLabel && (
            <div className="mt-1.5 text-[11px] text-text-tertiary">
              Event: <span className="font-semibold text-text-secondary">{eventLabel}</span>
            </div>
          )}
        </div>
      )}

      {/* Schedule (cron) */}
      {data.triggerType === 'schedule' && (
        <div>
          <FormField
            label="Schedule (cron)"
            required
            error={
              scheduleMissing ? 'Cron expression is required.' :
              cronInvalid ? 'Invalid cron expression — supports *, */N, N,M, A-B, exact values.' :
              undefined
            }
            hint={!scheduleMissing && !cronInvalid ? '5-field cron: minute hour day month weekday.' : undefined}
          >
            {(wiring) => (
              <Input
                {...wiring}
                type="text"
                mono
                invalid={scheduleMissing || cronInvalid}
                placeholder="*/15 * * * *"
                value={data.schedule ?? ''}
                onChange={(e) => onChange({ schedule: e.target.value })}
              />
            )}
          </FormField>
          <PreviewBox>
            {upcomingFires.length > 0 ? (
              <>
                <div className="mb-1 text-text-secondary">Next 3 fires:</div>
                {upcomingFires.map((d, i) => (
                  <div key={i}>{d.toLocaleString()}</div>
                ))}
              </>
            ) : (
              <span>Next fires: enter a valid cron expression to preview.</span>
            )}
          </PreviewBox>
        </div>
      )}

      {/* Webhook */}
      {data.triggerType === 'webhook' && (
        <div>
          <FormField
            label="Path"
            required
            error={
              webhookMissing ? 'Webhook path is required.' :
              webhookPathInvalid ? 'Path must be alphanumeric (plus _, -)' :
              undefined
            }
            hint={
              webhookMissing || webhookPathInvalid
                ? undefined
                : 'Alphanumeric, _, or - (max 64 chars). No leading slash.'
            }
          >
            {(wiring) => (
              <Input
                {...wiring}
                type="text"
                mono
                invalid={webhookMissing || webhookPathInvalid}
                placeholder="weekly-digest"
                value={webhookPathRaw}
                onChange={(e) => onChange({ webhookPath: e.target.value })}
              />
            )}
          </FormField>

          {/* Full URL preview / copy button */}
          <PreviewBox>
            {webhookFullUrl ? (
              <Inline gap="sm" align="center" wrap={false}>
                <span className="min-w-0 flex-1 break-all text-text-secondary">
                  <span className="mr-1 font-sans text-text-tertiary">Full URL:</span>
                  {webhookFullUrl}
                </span>
                <Button variant="ghost" size="sm" onClick={onCopyWebhookUrl} className="font-sans">
                  Copy
                </Button>
              </Inline>
            ) : (
              <span className="font-sans text-text-tertiary">Set a path above to see the URL</span>
            )}
          </PreviewBox>

          {/*
            Webhook signing secret — minted server-side on first save and
            round-tripped on every PipelineDefinition response. Surfaced
            here so the user can copy it into their webhook source's
            "secret" field. Hidden by default to avoid shoulder-surfing.
          */}
          <div className="mt-2">
            <FormField label="Signing secret">
              {() => (
                <PreviewBox>
                  {webhookSecret ? (
                    <Inline gap="sm" align="center" wrap={false}>
                      <span aria-label="webhook secret" className="min-w-0 flex-1 break-all text-text-secondary">
                        {secretRevealed ? webhookSecret : '•'.repeat(32)}
                      </span>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="font-sans"
                        onClick={() => setSecretRevealed((v) => !v)}
                      >
                        {secretRevealed ? 'Hide' : 'Reveal'}
                      </Button>
                      <Button variant="ghost" size="sm" className="font-sans" onClick={onCopyWebhookSecret}>
                        Copy
                      </Button>
                    </Inline>
                  ) : (
                    <span className="font-sans text-text-tertiary">
                      Save the pipeline to mint a signing secret. External callers
                      must send <code>X-Pipeline-Signature-256: sha256=&lt;hmac&gt;</code>.
                    </span>
                  )}
                </PreviewBox>
              )}
            </FormField>
            {/*
              FormField's `hint` prop is typed as plain string, but this
              description embeds a <code> tag — kept as a standalone element
              below the field rather than stripping the markup, matching
              FormField's own hint styling by hand (text-[11px] text-neutral).
            */}
            <div className="mt-1 text-[11px] text-text-tertiary">
              HMAC-SHA256 of the raw request body. Send as{' '}
              <code>X-Pipeline-Signature-256: sha256=&lt;hex&gt;</code>.
            </div>
          </div>
        </div>
      )}
    </Stack>
  );
}
