// frontend/src/components/pipelines/stepOutputs/MeetingOutputCard.tsx
//
// The run detail card for a `meeting:create` step's output.
//
// ## The calendar chip is the point
//
// This step creates a room and PROPOSES a time. It books nothing and invites
// nobody. A card that showed a title, a time and a row of faces would read as
// a booked meeting to every person who saw it — so `calendar: 'none'` is
// rendered as a chip reading "No calendar", next to a time chip that says
// whether the instant was proposed by this step or decided elsewhere
// (`timeSource`). Those two chips are the honest content; the rest is detail.
//
// ## Zero attendees is a real answer, not an empty state
//
// The handler records `attendees: []` plus a notice when the team name matched
// nothing in the directory. The card shows the notice rather than a "no
// attendees yet" placeholder, because nobody is going to be added later.
//
// The roster is `PresenceAvatars`, the library's own composite. The output
// carries plain userIds (not display names and not presence), so each id is
// passed as its own name and every one is marked `online: false` — this is a
// record of who was added to a room, not a claim that any of them is here now.

import { useMemo } from 'react';
import {
  Button,
  Card,
  Chip,
  Inline,
  PresenceAvatars,
  SkeletonCard,
  Stack,
  Text,
  type PresenceAvatarUser,
} from '@connorhoehn/ui-components/shared';
import type { MeetingStepOutput } from '../../../types/pipeline';

export interface MeetingOutputCardProps {
  output: MeetingStepOutput | null;
  state: 'pending' | 'running' | 'completed' | 'failed';
  error?: string | undefined;
  /** Opens the room. Omitted, no button is drawn. */
  onOpenRoom?: (output: MeetingStepOutput) => void;
  'data-testid'?: string;
}

/**
 * The start, in the VIEWER's timezone, named.
 *
 * The instant is stored UTC and the reader is not. Showing the raw ISO string
 * would make everyone do the conversion in their head, and showing a local
 * time with no zone would make a proposal look like it was agreed in the
 * reader's own zone. `timeZoneName: 'short'` says which zone this is.
 */
function formatStart(iso: string): string {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return iso;
  return new Date(at).toLocaleString(undefined, {
    weekday: 'short', month: 'short', day: 'numeric',
    hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
  });
}

export function MeetingOutputCard({
  output,
  state,
  error,
  onOpenRoom,
  'data-testid': testId = 'meeting-output-card',
}: MeetingOutputCardProps) {
  // PresenceAvatars takes users, not ids. The output has only ids, so the id
  // IS the name — inventing a display name here would be a fabrication — and
  // `online: false` because this records membership, not presence.
  const users = useMemo<PresenceAvatarUser[]>(
    () => (output?.attendees ?? []).map((userId) => ({
      id: userId,
      name: userId,
      online: false,
    })),
    [output],
  );

  if (state === 'failed') {
    return (
      <Card padding="md" data-testid={`${testId}-failed`}>
        <Stack gap="sm">
          <Chip tone="danger" size="sm">Meeting failed</Chip>
          <Text className="whitespace-pre-wrap break-words font-mono text-[12px] text-danger-fg">
            {error || 'The step failed and recorded no reason.'}
          </Text>
        </Stack>
      </Card>
    );
  }

  if (!output) {
    return (
      <Card padding="md" data-testid={`${testId}-pending`}>
        <Stack gap="sm">
          <Chip tone="neutral" size="sm">{state === 'running' ? 'Creating meeting…' : 'Meeting not started'}</Chip>
          <SkeletonCard width="100%" height="72px" rounded="lg" />
        </Stack>
      </Card>
    );
  }

  return (
    <Card padding="md" data-testid={testId}>
      <Stack gap="sm">
        <Inline align="center" gap="sm" wrap>
          <Text className="text-[13px] font-semibold text-text-primary" data-testid={`${testId}-title`}>
            {output.title}
          </Text>
          {onOpenRoom && (
            <div className="ml-auto">
              <Button
                size="sm"
                variant="ghost"
                onClick={() => onOpenRoom(output)}
                data-testid={`${testId}-open`}
              >
                Open room
              </Button>
            </div>
          )}
        </Inline>

        <Inline align="center" gap="sm" wrap>
          <Chip tone="info" size="sm" data-testid={`${testId}-starts-at`}>
            {formatStart(output.startsAt)}
          </Chip>
          <Chip tone="neutral" size="sm">{output.durationMinutes} min</Chip>
          <Chip
            tone={output.timeSource === 'given' ? 'neutral' : 'warning'}
            size="sm"
            data-testid={`${testId}-time-source`}
          >
            {output.timeSource === 'given' ? 'Time decided' : 'Time proposed'}
          </Chip>
          {/* The honesty chip. Never conditional on being 'none' — if a
              calendar is ever wired up, this must report whatever it says. */}
          <Chip
            tone={output.calendar === 'none' ? 'warning' : 'success'}
            size="sm"
            data-testid={`${testId}-calendar`}
          >
            {output.calendar === 'none' ? 'No calendar' : `Calendar: ${output.calendar}`}
          </Chip>
        </Inline>

        <Inline align="center" gap="sm" wrap>
          {output.attendeeCount > 0 ? (
            <>
              <PresenceAvatars users={users} maxVisible={6} size={22} />
              <Text className="text-[11px] text-text-secondary" data-testid={`${testId}-attendees`}>
                {`${output.attendeeCount} attendee${output.attendeeCount === 1 ? '' : 's'}${output.team ? ` · ${output.team.name}` : ''}`}
              </Text>
            </>
          ) : (
            <Text className="text-[11px] text-text-secondary" data-testid={`${testId}-attendees-none`}>
              Nobody was added to this room.
            </Text>
          )}
        </Inline>

        {output.notices?.map((line) => (
          <Text key={line} className="text-[11px] leading-[1.5] text-text-secondary" data-testid={`${testId}-notice`}>
            {line}
          </Text>
        ))}
      </Stack>
    </Card>
  );
}

export default MeetingOutputCard;
