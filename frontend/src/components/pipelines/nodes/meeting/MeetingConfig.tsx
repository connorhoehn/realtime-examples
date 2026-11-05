// frontend/src/components/pipelines/nodes/meeting/MeetingConfig.tsx
//
// Config panel for `meeting:create` nodes — the step that makes a real room
// with a named team on it and a PROPOSED time. Authored against platform-api's
// `src/loop/meetingStepHandler.ts`; see `MeetingNodeData` in types/pipeline.ts.
//
// ## The one thing this panel exists to say
//
// The step books no calendar and invites nobody. It creates a room and a
// proposed time, and the output carries `calendar: 'none'` to that effect. An
// author configuring "attendees" and "start time" will otherwise reasonably
// read this as scheduling a meeting, which it is not — so the panel says it in
// words, next to the time field, rather than leaving it to the run output.
//
// ## Time: two fields, and only one of them wins
//
// `startsAt` (an explicit ISO instant) beats `proposeInMinutes` (an offset
// from now) in the handler. Showing both as peers would hide that. The panel
// shows the offset as the default path and the explicit start as an override
// that visibly disables it, which is what the handler does.
//
// `team` is a name, not an id: the handler looks it up in the directory and
// adds whoever matched. No match is not an error — it records an empty
// attendee list and a notice saying nobody was found, and the panel says so
// rather than validating the name against a directory the editor cannot see.

import { FormField, Input, NumberInput, Stack } from '@connorhoehn/ui-components/shared';
import type { MeetingNodeData } from '../../../../types/pipeline';

export interface MeetingConfigProps {
  data: MeetingNodeData;
  onChange: (patch: Partial<MeetingNodeData>) => void;
}

/** The handler's own defaults, so the placeholders are not invented. */
const DEFAULT_PROPOSE_IN_MINUTES = 24 * 60;
const DEFAULT_DURATION_MINUTES = 30;

/** `1440 → 'in 1 day'`. Plain words for an offset a person has to picture. */
function describeOffset(minutes: number | undefined): string {
  if (minutes == null || !Number.isFinite(minutes) || minutes <= 0) return '';
  if (minutes % (24 * 60) === 0) {
    const days = minutes / (24 * 60);
    return `about ${days} day${days === 1 ? '' : 's'} from the run`;
  }
  if (minutes % 60 === 0) {
    const hours = minutes / 60;
    return `about ${hours} hour${hours === 1 ? '' : 's'} from the run`;
  }
  return `${minutes} minutes from the run`;
}

export function MeetingConfig({ data, onChange }: MeetingConfigProps) {
  const explicitStart = (data.startsAt ?? '').trim();
  const hasExplicitStart = explicitStart.length > 0;
  const startParsed = hasExplicitStart ? Date.parse(explicitStart) : NaN;
  // The handler ignores an unparseable startsAt and falls back to the offset.
  // Saying that is more useful than refusing to save it.
  const startUnusable = hasExplicitStart && Number.isNaN(startParsed);
  const proposeIn = data.proposeInMinutes ?? DEFAULT_PROPOSE_IN_MINUTES;

  return (
    <Stack gap="md">
      <FormField
        label="Meeting title"
        hint="Defaults to the step's label, then to the run's instruction. Truncated to 120 characters."
      >
        {(wiring) => (
          <Input
            {...wiring}
            value={data.title ?? ''}
            placeholder="From the step label"
            onChange={(e) => onChange({ title: e.target.value })}
            data-testid="meeting-title"
          />
        )}
      </FormField>

      <div>
        <FormField label="Team" hint="A team or person name, looked up in the directory at run time.">
          {(wiring) => (
            <Input
              {...wiring}
              value={data.team ?? ''}
              placeholder="Read from the title"
              onChange={(e) => onChange({ team: e.target.value })}
              data-testid="meeting-team"
            />
          )}
        </FormField>
        <div className="mt-1 text-[11px] text-neutral">
          A name that matches nothing is not a failure: the room is still created, with no
          attendees and a notice saying nobody was found.
        </div>
      </div>

      <div>
        <FormField
          label="Propose in (minutes)"
          hint="How far ahead the proposed start is. Ignored when an explicit start is set below."
        >
          {(wiring) => (
            <NumberInput
              {...wiring}
              min={1}
              value={data.proposeInMinutes}
              placeholder={String(DEFAULT_PROPOSE_IN_MINUTES)}
              disabled={hasExplicitStart && !startUnusable}
              onChange={(next) => onChange({ proposeInMinutes: next > 0 ? next : undefined })}
              onClear={() => onChange({ proposeInMinutes: undefined })}
              data-testid="meeting-propose-in"
            />
          )}
        </FormField>
        {!hasExplicitStart && (
          <div className="mt-1 text-[11px] text-neutral" data-testid="meeting-propose-hint">
            {describeOffset(proposeIn)}
            {data.proposeInMinutes == null ? ' (the default).' : '.'}
          </div>
        )}
      </div>

      <div>
        <FormField
          label="Explicit start (ISO)"
          hint="An instant something else already decided. Set, it overrides the offset above."
        >
          {(wiring) => (
            <Input
              {...wiring}
              value={data.startsAt ?? ''}
              placeholder="2026-09-23T06:00:00.000Z"
              onChange={(e) => onChange({ startsAt: e.target.value })}
              data-testid="meeting-starts-at"
            />
          )}
        </FormField>
        {startUnusable && (
          <div className="mt-1 text-[11px] text-warning-fg" data-testid="meeting-starts-at-unusable">
            Not a date the step can read. It will fall back to the proposed offset above.
          </div>
        )}
      </div>

      <FormField label="Duration (minutes)" hint="How long the meeting is meant to run.">
        {(wiring) => (
          <NumberInput
            {...wiring}
            min={1}
            value={data.durationMinutes}
            placeholder={String(DEFAULT_DURATION_MINUTES)}
            onChange={(next) => onChange({ durationMinutes: next > 0 ? next : undefined })}
            onClear={() => onChange({ durationMinutes: undefined })}
            data-testid="meeting-duration"
          />
        )}
      </FormField>

      {/* The honesty note. Not a nicety: without it this panel reads as a scheduler. */}
      <div
        className="rounded-md border border-border bg-surface-inset px-2.5 py-2 text-[11px] leading-[1.5] text-text-secondary"
        data-testid="meeting-calendar-notice"
      >
        This step books no calendar and sends no invitations. It creates a real room and a
        proposed time; the output records <span className="font-mono">calendar: &apos;none&apos;</span> to
        say so.
      </div>
    </Stack>
  );
}

export default MeetingConfig;
