// Automations for one document: an instruction the bot runs on a cadence,
// whose edits land as suggestions to review. Add one, see what is set up,
// run one now, remove one. Everything here is a library composite.
import { useMemo, useState } from 'react';
import {
  Banner,
  Button,
  Chip,
  EmptyState,
  FormField,
  IconButton,
  Input,
  Modal,
  Select,
  Stack,
  Textarea,
  CloseIcon,
} from '@connorhoehn/ui-components/shared';
import { useToastOptional } from '@connorhoehn/ui-components/shared';
import { CADENCE_PRESETS, CUSTOM_CADENCE, describeCadence, describeNextRun } from './cadence';
import { useDocumentAutomations } from './useDocumentAutomations';

export interface DocumentAutomationsModalProps {
  open: boolean;
  onClose: () => void;
  documentId: string;
  documentTitle?: string;
  idToken: string | null;
  requestedByName?: string;
  /** Where a "run now" goes to be watched. */
  onOpenRun?: (runId: string, pipelineId: string) => void;
}

export function DocumentAutomationsModal({ open, onClose, documentId, documentTitle, idToken, requestedByName, onOpenRun }: DocumentAutomationsModalProps) {
  const api = useDocumentAutomations(documentId, idToken, requestedByName);
  const { toast } = useToastOptional() ?? {};
  const [instruction, setInstruction] = useState('');
  const [cadence, setCadence] = useState<string>(CADENCE_PRESETS[2]!.id);
  const [customCron, setCustomCron] = useState('0 9 * * *');
  const [saving, setSaving] = useState(false);
  const cron = useMemo(
    () => (cadence === CUSTOM_CADENCE ? customCron.trim() : CADENCE_PRESETS.find((p) => p.id === cadence)?.cron ?? ''),
    [cadence, customCron],
  );
  const canAdd = instruction.trim().length > 0 && cron.length > 0 && !saving;

  const add = async () => {
    setSaving(true);
    const made = await api.create({ instruction: instruction.trim(), cron });
    setSaving(false);
    if (made) {
      setInstruction('');
      toast?.(`Automation added — next run ${describeNextRun(made.nextRunAt)}`, { type: 'success' });
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={documentTitle ? `Automations · ${documentTitle}` : 'Automations'}
      maxWidth={560}
      footer={
        <Stack gap="sm">
          <Button variant="secondary" size="sm" onClick={onClose} data-testid="automations-close">Done</Button>
        </Stack>
      }
      data-testid="document-automations"
    >
      <Stack gap="md">
        <p className="m-0 text-[13px] text-text-secondary">
          A doc bot runs an instruction against this page on a schedule. What it proposes lands as suggestions for you to accept or reject — nothing changes without you.
        </p>
        {api.error && <Banner variant="error" onDismiss={() => api.refresh()}>{api.error}</Banner>}

        <FormField label="Instruction" hint="What the bot should do each time, as you would say it in a /doc command." required>
          {({ labelId: _l, ...wiring }) => <Textarea
            {...wiring}
            value={instruction}
            onChange={(e) => setInstruction(e.target.value)}
            placeholder="Tighten the summary and make sure the action items are up to date"
            minRows={2}
            maxRows={5}
            data-testid="automation-instruction"
          />}
        </FormField>
        <FormField label="Cadence" required>
          {({ labelId: _l, ...wiring }) => <Select
            {...wiring}
            value={cadence}
            onChange={(e) => setCadence(e.target.value)}
            options={[...CADENCE_PRESETS.map((p) => ({ value: p.id, label: p.label })), { value: CUSTOM_CADENCE, label: 'Custom (cron)' }]}
            data-testid="automation-cadence"
          />}
        </FormField>
        {cadence === CUSTOM_CADENCE && (
          <FormField label="Cron" hint="minute hour day-of-month month day-of-week — in the server's local time.">
            {({ labelId: _l, ...wiring }) => <Input {...wiring} value={customCron} onChange={(e) => setCustomCron(e.target.value)} mono data-testid="automation-cron" />}
          </FormField>
        )}
        <Stack gap="sm" align="start">
          <Button variant="primary" size="sm" onClick={() => void add()} disabled={!canAdd} data-testid="automation-add">
            {saving ? 'Adding…' : 'Add automation'}
          </Button>
        </Stack>

        <FormField label={`Set up on this page${api.automations.length ? ` · ${api.automations.length}` : ''}`}>
          {() => api.automations.length === 0 ? (
            <EmptyState size="sm" title="No automations yet" body={api.loading ? 'Loading…' : 'Add one above and it runs on its own.'} testId="automations-empty" />
          ) : (
            <Stack gap="sm" data-testid="automations-list">
              {api.automations.map((a) => (
                <div key={a.id} className="flex items-start gap-3 rounded-lg border border-border bg-surface-panel px-3 py-2.5" data-testid="automation-row">
                  <Stack gap="xs" className="min-w-0 flex-1">
                    <span className="text-[13px] font-medium text-text-primary">{a.instruction}</span>
                    <span className="flex flex-wrap items-center gap-1.5 text-[12px] text-text-secondary">
                      <Chip size="xs" tone="neutral">{describeCadence(a.cron)}</Chip>
                      <span>next run {describeNextRun(a.nextRunAt)}</span>
                    </span>
                  </Stack>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={async () => {
                      const runId = await api.runNow(a.id);
                      if (runId) {
                        toast?.('Running now — suggestions will appear on the page', { type: 'success' });
                        onOpenRun?.(runId, a.id);
                      }
                    }}
                    data-testid="automation-run-now"
                  >
                    Run now
                  </Button>
                  <IconButton aria-label="Remove automation" title="Remove" variant="ghost" size="sm" icon={<CloseIcon size={14} />} onClick={() => void api.remove(a.id)} data-testid="automation-remove" />
                </div>
              ))}
            </Stack>
          )}
        </FormField>
      </Stack>
    </Modal>
  );
}

export default DocumentAutomationsModal;
