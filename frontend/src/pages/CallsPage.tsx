// frontend/src/pages/CallsPage.tsx
//
// The calls list — what Teams shows when you click the missed-call bubble.
// Every call attempt this person was part of, newest first: who, which way,
// when, how long, whether it was recorded, and a way to call back. Filters
// for missed, incoming and outgoing; voicemail is a filter too, so the shape
// is right when voicemail lands, and until then it says so rather than showing
// an empty table that looks broken.
//
// Rows come from platform-api's call log (`useCallLog`); opening this page is
// what marks missed calls as seen, which is what clears the nav bubble.

import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import {
  Button,
  Chip,
  EmptyState,
  PageHeader,
  SegmentedControl,
  Select,
  Table,
  TableBody,
  TableHead,
  TableRow,
  TableTd,
  TableTh,
} from '@connorhoehn/ui-components/shared';
import { useIdentityContext } from '../contexts/IdentityContext';
import { forwardingLabel, type ForwardingMode } from '../hooks/useCallForwarding';
import { useToast } from '../components/shared/ToastProvider';
import { AuthedAudio } from '@connorhoehn/ui-components/video';
import { markVoicemailListened, voicemailAudioUrl } from '../hooks/useVoicemail';
import { useHangoutDomain } from '../providers/HangoutDomainProvider';
import { usePeopleDirectory } from '../hooks/usePeopleDirectory';
import {
  counterpartsOf,
  formatCallDuration,
  placeLabelOf,
  useCallLog,
  useMissedCallCount,
  type CallLogEntry,
  type CallLogFilter,
} from '../hooks/useCallLog';
import { PLATFORM_API_URL } from '../utils/platformApi';

type Lane = CallLogFilter | 'voicemail';

const LANES: { label: string; value: Lane }[] = [
  { label: 'All', value: 'all' },
  { label: 'Missed', value: 'missed' },
  { label: 'Incoming', value: 'incoming' },
  { label: 'Outgoing', value: 'outgoing' },
  { label: 'Voicemail', value: 'voicemail' },
];

function relative(iso: string): string {
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 0) return '';
  const m = Math.floor(ms / 60_000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  return d === 1 ? 'yesterday' : `${d}d ago`;
}

/** What the row is, in one glyph and one word, the way a phone's log reads. */
function outcomeLabel(row: CallLogEntry): { glyph: string; label: string; tone: 'danger' | 'neutral' | 'success' | 'warning' } {
  // A call you walked into. There is no ring to have missed or declined, so
  // the only thing worth saying is that you were there — the hooked arrow
  // reads as "went in" rather than as either direction of a ring.
  //
  // U+FE0E is load-bearing: U+21AA has an emoji presentation and macOS picks
  // it by default, so the bare character rendered as a full-colour ↪️ in a
  // grey box beside the plain ↗ and ↙ of every other row. The variation
  // selector asks for the text form, which is what the column is made of.
  if (row.direction === 'joined') return { glyph: '↪\uFE0E', label: 'Joined', tone: 'success' };
  if (row.direction === 'incoming') {
    if (row.outcome === 'missed') return { glyph: '↙', label: 'Missed', tone: 'danger' };
    if (row.outcome === 'declined') return { glyph: '↙', label: 'Declined', tone: 'neutral' };
    if (row.outcome === 'answered') return { glyph: '↙', label: 'Incoming', tone: 'success' };
    if (row.outcome === 'cancelled') return { glyph: '↙', label: 'Cancelled', tone: 'neutral' };
    return { glyph: '↙', label: 'Ringing', tone: 'warning' };
  }
  if (row.outcome === 'answered') return { glyph: '↗', label: 'Outgoing', tone: 'success' };
  if (row.outcome === 'declined') return { glyph: '↗', label: 'Declined', tone: 'neutral' };
  if (row.outcome === 'cancelled') return { glyph: '↗', label: 'Cancelled', tone: 'neutral' };
  if (row.outcome === 'missed') return { glyph: '↗', label: 'No answer', tone: 'neutral' };
  return { glyph: '↗', label: 'Ringing', tone: 'warning' };
}

interface LobbyRecording { startedAt: number; recordingId: string }

/**
 * Which calls were recorded. Recordings are keyed by lobby, not by call, so a
 * row is "recorded" when a recording started inside its window — the same
 * join the conversation's Recordings tab makes.
 */
function useRecordingsForLobbies(lobbies: readonly string[], idToken: string | null): Map<string, LobbyRecording[]> {
  const [byLobby, setByLobby] = useState<Map<string, LobbyRecording[]>>(new Map());
  const key = lobbies.slice(0, 12).sort().join('|');
  useEffect(() => {
    if (!idToken || !key) return;
    let cancelled = false;
    void (async () => {
      const next = new Map<string, LobbyRecording[]>();
      await Promise.all(key.split('|').map(async (lobby) => {
        try {
          const res = await fetch(`${PLATFORM_API_URL}/api/recordings?limit=50&lobbyName=${encodeURIComponent(lobby)}`, { headers: { Authorization: `Bearer ${idToken}` } });
          if (!res.ok) return;
          const body = (await res.json()) as { items?: Array<{ recordingId?: string; startedAt?: string }> };
          next.set(lobby, (body.items ?? []).filter((r) => r.recordingId && r.startedAt).map((r) => ({ recordingId: String(r.recordingId), startedAt: Date.parse(String(r.startedAt)) })));
        } catch { /* a missing indicator is not an error */ }
      }));
      if (!cancelled) setByLobby(next);
    })();
    return () => { cancelled = true; };
  }, [key, idToken]);
  return byLobby;
}

const RECORDING_SLACK_MS = 2 * 60_000;

function recordingFor(row: CallLogEntry, byLobby: Map<string, LobbyRecording[]>): LobbyRecording | null {
  const list = byLobby.get(row.lobbyName);
  if (!list || !row.answeredAt) return null;
  const from = Date.parse(row.startedAt) - RECORDING_SLACK_MS;
  const to = Date.parse(row.endedAt ?? new Date().toISOString()) + RECORDING_SLACK_MS;
  return list.find((r) => r.startedAt >= from && r.startedAt <= to) ?? null;
}

export function CallsPage() {
  const { userId, idToken } = useIdentityContext();
  const { openHangout, joinRoomBySlug, callForwarding, setCallForwarding } = useHangoutDomain();
  const { toast } = useToast();
  const people = usePeopleDirectory({ includeSelf: true });
  const [lane, setLane] = useState<Lane>('all');
  const filter: CallLogFilter = lane;
  const { calls, loading, error, refresh } = useCallLog(idToken, filter);
  const { markSeen } = useMissedCallCount(idToken);

  // Looking at the list is what clears the bubble.
  useEffect(() => { void markSeen(); }, [markSeen]);

  const nameOf = useMemo(() => {
    const map = new Map(people.map((p) => [p.userId, p.displayName]));
    return (id: string, fallback?: string) => map.get(id) ?? fallback ?? id;
  }, [people]);

  const lobbies = useMemo(() => [...new Set(calls.filter((c) => c.outcome === 'answered').map((c) => c.lobbyName))], [calls]);
  const recordings = useRecordingsForLobbies(lobbies, idToken);

  // Forwarding is a rule about the NEXT ring, so it sits with the list of
  // the last ones. Forward needs a target before it is a rule at all; until
  // one is picked the mode shows but nothing is saved.
  const [pendingMode, setPendingMode] = useState<ForwardingMode | null>(null);
  const mode: ForwardingMode = pendingMode ?? callForwarding.mode;
  const changeForwarding = async (next: { mode: ForwardingMode; toUserId?: string }) => {
    try {
      await setCallForwarding(next);
      setPendingMode(null);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not update forwarding', { type: 'error' });
    }
  };
  const others = people.filter((p) => p.userId !== userId);

  const callBack = (row: CallLogEntry) => {
    // Calling a PLACE back means walking back into it. A room cannot be
    // re-entered by lobby name alone — it needs a participant session minted
    // first, which is the whole job of joinRoomBySlug.
    if (row.lobbyName.startsWith('room:')) {
      joinRoomBySlug(row.lobbyName.slice('room:'.length));
      return;
    }
    // Otherwise: the people if the row names any, and the lobby itself when it
    // does not — the shared hangout re-opened the ordinary way, so it still
    // announces the arrival the way walking in from the header does.
    const ids = counterpartsOf(row, userId);
    openHangout(ids.length > 0 ? undefined : row.lobbyName, ids, ids.map((id) => nameOf(id)), row.audioOnly);
  };

  return (
    <div data-testid="calls-page" className="flex h-full flex-col gap-4 p-6">
      <PageHeader
        title="Calls"
        description="Every call you were part of, newest first. Missed calls clear from the badge once you have seen them here."
        actions={<Button variant="ghost" size="sm" onClick={refresh} data-testid="calls-refresh">Refresh</Button>}
      />
      <div className="flex flex-wrap items-center gap-3" data-testid="call-forwarding">
        <span className="text-sm text-text-secondary">Incoming calls</span>
        <SegmentedControl
          aria-label="Call forwarding"
          size="sm"
          options={[
            { label: 'Ring me', value: 'off' },
            { label: 'Do not disturb', value: 'dnd' },
            { label: 'Forward to…', value: 'forward' },
          ]}
          value={mode}
          onChange={(v) => {
            const next = v as ForwardingMode;
            if (next === 'forward') { setPendingMode('forward'); return; }
            void changeForwarding({ mode: next });
          }}
        />
        {mode === 'forward' && (
          <Select
            aria-label="Forward calls to"
            size="sm"
            placeholder="Choose a person"
            value={callForwarding.mode === 'forward' ? callForwarding.toUserId ?? '' : ''}
            options={others.map((p) => ({ label: p.displayName, value: p.userId }))}
            onChange={(e) => { if (e.target.value) void changeForwarding({ mode: 'forward', toUserId: e.target.value }); }}
            data-testid="call-forwarding-target"
          />
        )}
        {forwardingLabel(callForwarding, (id) => nameOf(id)) && (
          <Chip tone="warning" size="sm" data-testid="call-forwarding-status">{forwardingLabel(callForwarding, (id) => nameOf(id))}</Chip>
        )}
      </div>
      <SegmentedControl
        aria-label="Which calls to show"
        options={LANES}
        value={lane}
        onChange={(v) => setLane(v as Lane)}
        size="sm"
      />

      {lane === 'voicemail' && !loading && !error && calls.length === 0 ? (
        <EmptyState
          title="No voicemail"
          description="When somebody rings you and you don't pick up, they can leave a message; it lands here."
          data-testid="calls-voicemail-empty"
        />
      ) : lane === 'voicemail' && !error ? (
        <Table data-testid="voicemail-table">
          <TableHead>
            <TableRow>
              <TableTh>From</TableTh>
              <TableTh>When</TableTh>
              <TableTh>Length</TableTh>
              <TableTh>Message</TableTh>
              <TableTh aria-label="Actions" />
            </TableRow>
          </TableHead>
          <TableBody>
            {calls.map((row) => (
              <TableRow key={row.callId} data-testid={`voicemail-row-${row.callId}`}>
                <TableTd>
                  <span className="flex items-center gap-2">
                    <span className="font-medium text-text-primary">{nameOf(row.callerId, row.callerName)}</span>
                    {!row.seenAt ? <Chip size="xs" tone="danger">New</Chip> : null}
                  </span>
                </TableTd>
                <TableTd><span title={row.startedAt} className="text-text-secondary">{relative(row.startedAt)}</span></TableTd>
                <TableTd><span className="tabular-nums text-text-secondary">{formatCallDuration(row.voicemailDurationMs)}</span></TableTd>
                <TableTd>
                  {row.voicemailId && idToken ? (
                    <AuthedAudio
                      src={voicemailAudioUrl(row.voicemailId)}
                      getAuthToken={() => idToken}
                      onFirstPlay={() => void markVoicemailListened(idToken, row.voicemailId!)}
                      className="h-8 max-w-xs"
                      data-testid={`voicemail-audio-${row.callId}`}
                    />
                  ) : <span className="text-text-tertiary">—</span>}
                </TableTd>
                <TableTd>
                  <Button variant="ghost" size="sm" onClick={() => callBack(row)} data-testid={`call-back-${row.callId}`}>Call back</Button>
                </TableTd>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : error ? (
        <EmptyState title="Couldn't load your calls" description={error} data-testid="calls-error" />
      ) : !loading && calls.length === 0 ? (
        <EmptyState
          title={lane === 'missed' ? 'No missed calls' : 'No calls yet'}
          description={lane === 'missed' ? 'Nothing rang out unanswered.' : 'Calls you make or receive will be listed here, with who, when and how long.'}
          data-testid="calls-empty"
        />
      ) : (
        <Table data-testid="calls-table">
          <TableHead>
            <TableRow>
              <TableTh>With</TableTh>
              <TableTh>Type</TableTh>
              <TableTh>When</TableTh>
              <TableTh>Length</TableTh>
              <TableTh>Recording</TableTh>
              <TableTh aria-label="Actions" />
            </TableRow>
          </TableHead>
          <TableBody>
            {calls.map((row) => {
              // Name the people if there are any, otherwise name the PLACE:
              // a room call and the shared hangout have no counterpart, and
              // so did every ambient invite ever logged, which is why this
              // column used to read "Unknown".
              const who = counterpartsOf(row, userId).map((id) => nameOf(id, id === row.callerId ? row.callerName : undefined)).join(', ')
                || placeLabelOf(row.lobbyName)
                || 'Unknown';
              const o = outcomeLabel(row);
              const rec = recordingFor(row, recordings);
              return (
                <TableRow key={row.callId} data-testid={`call-row-${row.callId}`} data-outcome={row.outcome} data-direction={row.direction}>
                  <TableTd>
                    <span className="flex items-center gap-2">
                      <span aria-hidden="true" className={o.tone === 'danger' ? 'text-danger' : 'text-text-tertiary'}>{o.glyph}</span>
                      <span className="font-medium text-text-primary">{who}</span>
                      {row.audioOnly ? <Chip size="xs" tone="neutral">audio</Chip> : null}
                      {row.voicemailId ? <Chip size="xs" tone="info">Voicemail</Chip> : null}
                    </span>
                  </TableTd>
                  <TableTd><Chip size="xs" tone={o.tone}>{o.label}</Chip></TableTd>
                  <TableTd><span title={row.startedAt} className="text-text-secondary">{relative(row.startedAt)}</span></TableTd>
                  <TableTd><span className="tabular-nums text-text-secondary">{formatCallDuration(row.durationMs)}</span></TableTd>
                  <TableTd>
                    {rec ? (
                      <Link to={`/social/recordings/${encodeURIComponent(rec.recordingId)}`} className="text-info underline-offset-2 hover:underline" data-testid={`call-recording-${row.callId}`}>
                        ● Recorded
                      </Link>
                    ) : (
                      <span className="text-text-tertiary">—</span>
                    )}
                  </TableTd>
                  <TableTd>
                    <Button variant="ghost" size="sm" onClick={() => callBack(row)} data-testid={`call-back-${row.callId}`}>
                      Call back
                    </Button>
                  </TableTd>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
    </div>
  );
}

export default CallsPage;
