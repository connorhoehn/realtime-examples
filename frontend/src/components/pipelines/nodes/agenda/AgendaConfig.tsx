// frontend/src/components/pipelines/nodes/agenda/AgendaConfig.tsx
//
// Config panel for `agenda:write` nodes — the step that turns a drafted agenda
// into a real `page` document in the Documents explorer, so the deck can cite
// it. Authored against platform-api's `src/loop/agendaStepHandler.ts`; see
// `AgendaNodeData` in types/pipeline.ts.
//
// Same three-tier input resolution as the deck step — `agenda` inline, then
// `agendaFrom`, then the handler's fallback context paths — so nothing here is
// marked required either. The one ordering difference is worth stating on
// screen: the agenda step reads the INLINE agenda FIRST (the deck step reads
// its `specFrom` first), so a fixture agenda wins over the path. Getting that
// backwards in the copy would send an author looking for a model draft that
// never gets read.
//
// The inline agenda is shown as its real items rather than as JSON. It is
// three short lines of text in practice, a person can check it at a glance,
// and a JSON blob in a 350px rail is unreadable. It is read-only for the same
// reason the deck's pinned spec is: this is the fixture path's output, and the
// place to edit an agenda is the page the step writes.

import { FormField, Input, Chip, Stack } from '@connorhoehn/ui-components';
import type { Agenda, AgendaNodeData } from '../../../../types/pipeline';
import CodeEditor from '../../../shared/CodeEditor';

export interface AgendaConfigProps {
  data: AgendaNodeData;
  onChange: (patch: Partial<AgendaNodeData>) => void;
}

/**
 * The paths the handler reads when `agendaFrom` is empty, in its own order,
 * plus the planner's real shape (`$.steps.<agentNodeId>.text`).
 */
const AGENDA_VARIABLES = [
  'context.steps',
  '$.steps.draft.text',
  '$.agenda',
  '$.agendaDraft',
];

/** The inline agenda, when it is a real object rather than JSON text. */
function inlineAgenda(agenda: AgendaNodeData['agenda']): Agenda | null {
  if (!agenda || typeof agenda !== 'object') return null;
  const items = (agenda as { items?: unknown }).items;
  if (!Array.isArray(items)) return null;
  return agenda as Agenda;
}

export function AgendaConfig({ data, onChange }: AgendaConfigProps) {
  const pinned = inlineAgenda(data.agenda);
  // A string `agenda` is legal (the handler parses JSON text), but it is not
  // something to render as items — it is shown as "present" and nothing more.
  const hasInline = data.agenda != null;

  return (
    <Stack gap="md">
      <FormField
        label="Page title"
        hint="The agenda page's title. Defaults to the agenda's own, then the step label. Truncated to 120 characters."
      >
        {(wiring) => (
          <Input
            {...wiring}
            value={data.title ?? ''}
            placeholder="From the agenda"
            onChange={(e) => onChange({ title: e.target.value })}
            data-testid="agenda-title"
          />
        )}
      </FormField>

      <div>
        <FormField
          label="Agenda from"
          hint="A context path or {{ context.x }} template. Resolves to the agenda object, or to the JSON text a model answered with."
        >
          {() => (
            <CodeEditor
              language="template"
              value={data.agendaFrom ?? ''}
              onChange={(next) => onChange({ agendaFrom: next })}
              variables={AGENDA_VARIABLES}
              minLines={2}
              placeholder="$.steps.agent:s2.text"
              aria-label="Agenda from"
            />
          )}
        </FormField>
        <div className="mt-1 text-[11px] text-neutral" data-testid="agenda-from-hint">
          {hasInline
            ? 'This node carries a pinned agenda, and the step reads that FIRST — this path is only used if the pinned one is removed.'
            : 'Left empty, the step looks in $.steps.draft.text, then $.agenda, then $.agendaDraft.'}
        </div>
      </div>

      {hasInline && (
        <FormField
          label="Pinned agenda"
          hint="Written by the deck-fixture path. Read-only here — edit the page the step writes."
        >
          {() => (
            <div data-testid="agenda-inline">
              {pinned ? (
                <ol className="m-0 flex list-decimal flex-col gap-1 pl-4">
                  {pinned.items.map((item, i) => (
                    <li key={`${i}-${item.text}`} className="text-[11px] leading-[1.5] text-text-secondary">
                      {item.text}
                      {item.owner ? <span className="text-text-tertiary"> — {item.owner}</span> : null}
                      {item.minutes != null ? <span className="text-text-tertiary"> ({item.minutes}m)</span> : null}
                    </li>
                  ))}
                </ol>
              ) : (
                <Chip tone="info" size="sm">Agenda present (as JSON text)</Chip>
              )}
            </div>
          )}
        </FormField>
      )}

      <div
        className="rounded-md border border-border bg-surface-inset px-2.5 py-2 text-[11px] leading-[1.5] text-text-secondary"
        data-testid="agenda-write-notice"
      >
        The step writes a <span className="font-mono">page</span> document, at most 20 items, and
        declares it as the run&apos;s artifact so a later deck step can cite it. If the row is created
        but the body cannot be written, the output records{' '}
        <span className="font-mono">written: &apos;row-only&apos;</span> rather than reporting success.
      </div>
    </Stack>
  );
}

export default AgendaConfig;
