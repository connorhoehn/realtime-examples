import { describe, expect, it } from 'vitest';
import {
  callIdFromSearch,
  callPeople,
  inCallCount as inCallCountOf,
  callInviteLink,
  callErrorBanner,
  callMetaLine,
  describeCallError,
  dockShown,
  callSurfaceReducer,
  collaboratorRows,
  commitCallTitle,
  defaultCallTitle,
  documentIdFromPath,
  followBarCopy,
  firstName,
  formatElapsed,
  headerCallAction,
  incomingCompact,
  incomingCopy,
  isDocumentCallInvite,
  isDocumentCallLobby,
  meterLevel,
  readResume,
  RESUME_WINDOW_MS,
  lostCallMessage,
  inviteTargets,
  NO_CALL_SURFACE,
  peopleSelectedLabel,
  presentControl,
  presenterOf,
  reviewDocumentItems,
  screenShareDisabledReason,
  startDisabledReason,
  tileName,
  tileOrder,
  toolbarCallLabel,
  type CallMetaLike,
  type CallParticipantLike,
} from '../documentCallModel';

const person = (over: Partial<CallParticipantLike> & { userId: string }): CallParticipantLike => ({
  displayName: over.userId,
  state: 'in-call',
  audioOn: true,
  cameraOn: true,
  screenSharing: false,
  presenting: false,
  isHost: false,
  ...over,
});

const meta = (over: Partial<CallMetaLike> = {}): CallMetaLike => ({
  callId: 'c1',
  documentId: 'auth',
  title: 'Auth architecture review',
  documentIds: ['auth', 'brief'],
  hostUserId: 'connor',
  media: 'video',
  startedAt: 0,
  presenting: null,
  ...over,
});

const roster = [
  person({ userId: 'connor', displayName: 'Connor Hoehn', isHost: true }),
  person({ userId: 'alice', displayName: 'Alice Chen', presenting: true }),
  person({ userId: 'frank', displayName: 'Frank Davis' }),
  person({ userId: 'bob', displayName: 'Bob Martinez', cameraOn: false, audioOn: false }),
];

describe('names', () => {
  it('takes the first name for the follow bar', () => {
    expect(firstName('Alice Chen')).toBe('Alice');
    expect(firstName('  Bob   Martinez ')).toBe('Bob');
    expect(firstName('dev-carol')).toBe('dev-carol');
    expect(firstName('')).toBe('');
  });
});

describe('times and counts', () => {
  it('formats elapsed as MM:SS and H:MM:SS', () => {
    expect(formatElapsed(581_000)).toBe('09:41');
    expect(formatElapsed(3_725_000)).toBe('1:02:05');
    expect(formatElapsed(null)).toBe('00:00');
    expect(formatElapsed(-5)).toBe('00:00');
  });

  it('reads the meta line per phase', () => {
    expect(callMetaLine('active', 4, 581_000)).toEqual({ text: '4 people · 09:41', tone: 'default' });
    expect(callMetaLine('active', 1, 0).text).toBe('1 person · 00:00');
    expect(callMetaLine('connecting', 4, 0).text).toBe('Connecting…');
    expect(callMetaLine('reconnecting', 4, 0)).toEqual({ text: 'Reconnecting…', tone: 'warning' });
  });
});

describe('header action and toolbar', () => {
  it('is Call with no call, Call · N in it, Join · N outside it', () => {
    expect(headerCallAction({ call: null, joined: false, phase: 'idle', participants: [] })).toEqual({ intent: 'start', label: 'Call', live: false });
    expect(headerCallAction({ call: meta(), joined: true, phase: 'active', participants: roster }).label).toBe('Call · 4');
    const join = headerCallAction({ call: meta(), joined: false, phase: 'idle', participants: roster.slice(0, 3) });
    expect(join).toEqual({ intent: 'join', label: 'Join · 3', live: true });
  });

  it('does not count invitees and leavers', () => {
    const withInvitees = [...roster, person({ userId: 'carol', state: 'ringing' }), person({ userId: 'dan', state: 'left' })];
    expect(headerCallAction({ call: meta(), joined: true, phase: 'active', participants: withInvitees }).label).toBe('Call · 4');
  });

  it('offers Call, not Join · 0, for an ended or empty call', () => {
    expect(headerCallAction({ call: { ...meta(), endedAt: 5 } as CallMetaLike, joined: false, phase: 'idle', participants: roster }).label).toBe('Call');
    expect(headerCallAction({ call: meta(), joined: false, phase: 'error', participants: [] }).label).toBe('Call');
    expect(lostCallMessage('Lost the call — session ended')).toBe('Lost the call — session ended');
    expect(lostCallMessage('session ended')).toBe('Lost the call — session ended');
  });

  it('takes a known count when the roster is not loaded yet', () => {
    expect(headerCallAction({ call: meta(), joined: false, phase: 'idle', participants: [] }, 3).label).toBe('Join · 3');
  });

  it('labels the toolbar Start call on a document, In call in one, Call elsewhere', () => {
    expect(toolbarCallLabel({ onDocument: true, documentCallLive: false, inDocumentCall: false, inOtherCall: false })).toBe('Start call');
    expect(toolbarCallLabel({ onDocument: true, documentCallLive: true, inDocumentCall: false, inOtherCall: false })).toBe('Call');
    expect(toolbarCallLabel({ onDocument: true, documentCallLive: true, inDocumentCall: true, inOtherCall: false })).toBe('In call');
    expect(toolbarCallLabel({ onDocument: false, documentCallLive: false, inDocumentCall: false, inOtherCall: false })).toBe('Call');
    expect(toolbarCallLabel({ onDocument: false, documentCallLive: false, inDocumentCall: false, inOtherCall: true })).toBe('In call');
  });
});

describe('start drawer', () => {
  it('defaults the title and reverts an emptied one', () => {
    expect(defaultCallTitle('Auth architecture')).toBe('Auth architecture review');
    expect(defaultCallTitle('  ')).toBe('Document review');
    expect(commitCallTitle('  ', 'Auth architecture')).toBe('Auth architecture review');
    expect(commitCallTitle(' Kickoff ', 'Auth architecture')).toBe('Kickoff');
  });

  it('counts people selected', () => {
    expect(peopleSelectedLabel(0)).toBe('No one selected');
    expect(peopleSelectedLabel(1)).toBe('1 person selected');
    expect(peopleSelectedLabel(2)).toBe('2 people selected');
  });

  it('builds collaborator rows without self and without duplicates', () => {
    const rows = collaboratorRows([
      { userId: 'connor', displayName: 'Connor', presence: 'online' },
      { userId: 'alice', displayName: 'Alice Chen', presence: 'online' },
      { userId: 'frank', displayName: 'Frank Davis', presence: 'offline' },
      { userId: 'alice', displayName: 'Alice again', presence: 'away' },
      { userId: 'carol', displayName: 'Carol Johnson', presence: 'away' },
    ], 'connor');
    expect(rows.map((r) => [r.userId, r.statusLabel])).toEqual([['alice', 'Online'], ['frank', 'Offline'], ['carol', 'Away']]);
  });

  it('rings the selected people only when ring is on', () => {
    expect(inviteTargets(['alice', 'frank', 'alice'], true)).toEqual(['alice', 'frank']);
    expect(inviteTargets(['alice'], false)).toEqual([]);
  });

  it('gives a reason when Start call is disabled', () => {
    expect(startDisabledReason({ title: '', permission: 'granted', micOn: true, cameraOn: true, starting: false })).toBe('Give the call a title');
    expect(startDisabledReason({ title: 'x', permission: 'prompt', micOn: true, cameraOn: false, starting: false })).toMatch(/permission/);
    expect(startDisabledReason({ title: 'x', permission: 'prompt', micOn: false, cameraOn: false, starting: false })).toBeNull();
    expect(startDisabledReason({ title: 'x', permission: 'denied', micOn: true, cameraOn: true, starting: false })).toBeNull();
  });
});

describe('review documents', () => {
  const titles: Record<string, string> = { auth: 'Auth architecture', brief: 'Migration brief', notes: 'Notes' };
  it('puts the host first and lets every row, host included, be removed', () => {
    const items = reviewDocumentItems({ documentIds: ['brief', 'auth'], hostDocumentId: 'auth', titleOf: (id) => titles[id] });
    expect(items.map((i) => [i.id, i.removable])).toEqual([['auth', true], ['brief', true]]);
    expect(items[0]!.subline).toBeUndefined();
  });

  it('drops the host once it is removed, and can end up empty', () => {
    expect(reviewDocumentItems({ documentIds: ['brief'], hostDocumentId: 'auth', titleOf: (id) => titles[id] }).map((i) => i.id)).toEqual(['brief']);
    expect(reviewDocumentItems({ documentIds: [], hostDocumentId: 'auth', titleOf: (id) => titles[id] })).toEqual([]);
  });

  it('marks the presented row and the one after it', () => {
    const items = reviewDocumentItems({ documentIds: ['auth', 'brief', 'notes'], hostDocumentId: 'auth', titleOf: (id) => titles[id], presenting: { documentId: 'auth', name: 'Alice' } });
    expect(items.map((i) => i.subline)).toEqual(['Presenting · Alice', 'Up next', undefined]);
    expect(items[0]!.selected).toBe(true);
  });
});

describe('people', () => {
  it('names the presenter by first name', () => {
    expect(presenterOf(meta({ presenting: { documentId: 'auth', userId: 'alice', since: 1 } }), roster)).toEqual({ documentId: 'auth', userId: 'alice', name: 'Alice' });
    expect(presenterOf(meta(), roster)).toBeNull();
  });

  it('switches present to stop, and blocks non-hosts while someone else presents', () => {
    expect(presentControl({ selfUserId: 'alice', isHost: false, currentDocumentId: 'auth', presenting: { userId: 'alice', name: 'Alice' } })).toEqual({ label: 'Stop presenting', next: null });
    expect(presentControl({ selfUserId: 'frank', isHost: false, currentDocumentId: 'auth', presenting: { userId: 'alice', name: 'Alice' } }).disabledReason).toBe('Alice is presenting');
    expect(presentControl({ selfUserId: 'connor', isHost: true, currentDocumentId: 'auth', presenting: { userId: 'alice', name: 'Alice' } }).disabledReason).toBeUndefined();
    expect(presentControl({ selfUserId: 'frank', isHost: false, currentDocumentId: 'brief', presenting: null })).toEqual({ label: 'Present this document', next: 'brief' });
  });

  it('keeps an offline invitee as notified (not in the call)', () => {
    const rows = callPeople([person({ userId: 'connor', isHost: true }), person({ userId: 'carol', state: 'notified' })]);
    expect(rows.map((r) => [r.userId, r.state])).toEqual([['connor', 'in-call'], ['carol', 'notified']]);
    expect(inCallCountOf(rows)).toBe(1);
  });

  it('marks a person the host made view-only, and nobody else', () => {
    const rows = callPeople([person({ userId: 'connor', isHost: true }), person({ userId: 'bob', publishRevoked: true })]);
    expect(rows.map((r) => [r.userId, r.access])).toEqual([['connor', undefined], ['bob', 'view-only']]);
    expect('access' in rows[0]).toBe(false);
  });

  it('orders people rows host, in call, invitees, left', () => {
    const rows = callPeople([
      person({ userId: 'carol', state: 'ringing' }),
      person({ userId: 'dan', state: 'left' }),
      person({ userId: 'frank' }),
      person({ userId: 'alice', isHost: true }),
      { ...person({ userId: 'connor' }), isSelf: true },
    ]);
    expect(rows.map((r) => r.userId)).toEqual(['alice', 'frank', 'connor', 'carol', 'dan']);
    expect(rows.find((r) => r.userId === 'connor')!.isLocal).toBe(true);
  });

  it('orders tiles host first, then join order, and drops people not on the call', () => {
    const list = [person({ userId: 'alice' }), person({ userId: 'carol', state: 'ringing' }), person({ userId: 'connor' }), person({ userId: 'bob', state: 'reconnecting' })];
    expect(tileOrder(list, 'connor').map((p) => p.userId)).toEqual(['alice', 'connor', 'bob']);
    const hosted = [person({ userId: 'bob' }), person({ userId: 'frank' }), person({ userId: 'connor', isHost: true }), person({ userId: 'alice' })];
    const seq = new Map([['connor', 0], ['alice', 1], ['frank', 2], ['bob', 3]]);
    expect(tileOrder(hosted, 'connor', seq).map((p) => p.userId)).toEqual(['connor', 'alice', 'frank', 'bob']);
    expect(callPeople(hosted, seq).map((p) => p.userId)).toEqual(['connor', 'alice', 'frank', 'bob']);
    expect(tileName({ userId: 'connor', displayName: 'Connor Hoehn' }, 'connor')).toBe('You');
  });

  it('disables share while someone else shares', () => {
    const sharing = [person({ userId: 'alice', displayName: 'Alice Chen', screenSharing: true }), person({ userId: 'connor' })];
    expect(screenShareDisabledReason(sharing, 'connor')).toBe('Alice is sharing');
    expect(screenShareDisabledReason(sharing, 'alice')).toBeUndefined();
  });

  it('reads the follow bar with the section', () => {
    const loc = { documentId: 'auth', sectionId: 's1', sectionTitle: 'Session flow' };
    expect(followBarCopy({ userId: 'alice', location: loc }, roster)).toEqual({ name: 'Alice', location: 'Session flow' });
    expect(followBarCopy({ userId: 'alice', location: null }, roster)).toEqual({ name: 'Alice' });
    expect(followBarCopy(null, roster)).toBeNull();
  });
});

describe('incoming', () => {
  it('goes compact below 1440, with a queue, or in a call', () => {
    expect(incomingCompact({ viewportWidth: 1672, queueLength: 1, inCall: false })).toBe(false);
    expect(incomingCompact({ viewportWidth: 1280, queueLength: 1, inCall: false })).toBe(true);
    expect(incomingCompact({ viewportWidth: 1672, queueLength: 2, inCall: false })).toBe(true);
    expect(incomingCompact({ viewportWidth: 1672, queueLength: 1, inCall: true })).toBe(true);
  });

  it('uses the mockup copy in both forms', () => {
    expect(incomingCopy({ compact: false, documentCount: 2, participantCount: 3 })).toEqual({ invited: 'invited you to a review', moreDocuments: '+1 document', inCall: '3 people in the call' });
    expect(incomingCopy({ compact: true, documentCount: 2, participantCount: 3 })).toEqual({ invited: 'invited you', moreDocuments: '+1', inCall: '3 in call' });
    expect(incomingCopy({ compact: false, documentCount: 1, participantCount: 0 })).toEqual({ invited: 'invited you to a review', moreDocuments: null, inCall: 'Nobody has joined yet' });
  });
});

describe('document invites', () => {
  it('recognises a document-review invite frame and nothing else', () => {
    expect(isDocumentCallInvite({ type: 'call', action: 'invite', data: { kind: 'document-review' } })).toBe(true);
    expect(isDocumentCallInvite({ type: 'call', action: 'invite', data: { lobbyName: 'dm' } })).toBe(false);
    expect(isDocumentCallInvite({ type: 'call', action: 'accepted', data: { kind: 'document-review' } })).toBe(false);
    expect(isDocumentCallInvite(null)).toBe(false);
  });
});

describe('links and routes', () => {
  it('builds and reads the invite link', () => {
    expect(callInviteLink('http://localhost:15184/', 'auth', 'c 1')).toBe('http://localhost:15184/documents/auth?call=c%201');
    expect(callIdFromSearch('?call=c1&as=alice')).toBe('c1');
    expect(callIdFromSearch('?as=alice')).toBeNull();
  });

  it('reads a document id from the route, not the explorer views', () => {
    expect(documentIdFromPath('/documents/abc')).toBe('abc');
    expect(documentIdFromPath('/documents/templates')).toBeNull();
    expect(documentIdFromPath('/documents')).toBeNull();
    expect(documentIdFromPath('/social/chat')).toBeNull();
  });
});

describe('right-column surface', () => {
  it('returns from settings to what was open', () => {
    let s = callSurfaceReducer(NO_CALL_SURFACE, { type: 'open', surface: 'panel' });
    s = callSurfaceReducer(s, { type: 'settings', tab: 'effects' });
    expect(s).toEqual({ surface: 'settings', returnTo: 'panel', settingsTab: 'effects' });
    s = callSurfaceReducer(s, { type: 'settings', tab: 'audio-video' });
    expect(s.returnTo).toBe('panel');
    s = callSurfaceReducer(s, { type: 'settings-done' });
    expect(s.surface).toBe('panel');
  });

  it('toggles and closes', () => {
    const open = callSurfaceReducer(NO_CALL_SURFACE, { type: 'toggle', surface: 'start' });
    expect(open.surface).toBe('start');
    expect(callSurfaceReducer(open, { type: 'toggle', surface: 'start' }).surface).toBeNull();
    expect(callSurfaceReducer(open, { type: 'close' }).surface).toBeNull();
  });
});

describe('resume after reload', () => {
  it('reads a recent record and refuses an old or broken one', () => {
    const rec = { callId: 'c1', documentId: 'd1', micOn: true, cameraOn: false, at: 1000 };
    expect(readResume(JSON.stringify(rec), 2000)).toEqual(rec);
    expect(readResume(JSON.stringify(rec), 1000 + RESUME_WINDOW_MS + 1)).toBeNull();
    expect(readResume('{nope', 2000)).toBeNull();
    expect(readResume(null, 2000)).toBeNull();
  });
  it('knows a document-call lobby', () => {
    expect(isDocumentCallLobby('3a6e5bd5-feff-46ad-9ced-41c7315b1974')).toBe(true);
    expect(isDocumentCallLobby('room:design')).toBe(false);
    expect(isDocumentCallLobby('global-hangout')).toBe(false);
  });
});


describe('meterLevel', () => {
  it('maps linear RMS to a dBFS meter', () => {
    expect(meterLevel(0)).toBe(0);
    expect(meterLevel(4)).toBe(1);
    // RMS 0.1 (a fake 440 Hz tone; RM reports ×4 = 0.4) → -20 dBFS → 2/3 → ~6-7 of 10.
    expect(meterLevel(0.4)).toBeCloseTo(2 / 3, 2);
    expect(meterLevel(0.004)).toBe(0);
  });
});

describe('a failed join is never silent (SPEC §2.5)', () => {
  it('dockShown: in the call always; a join this browser attempted while connecting, ended or failed; never for a stale record', () => {
    expect(dockShown({ inCall: true, attempted: false, phase: 'active' })).toBe(true);
    expect(dockShown({ inCall: false, attempted: true, phase: 'connecting' })).toBe(true);
    // A failed start stays in the start drawer (its own banner), never the dock.
    expect(dockShown({ inCall: false, attempted: false, phase: 'starting' })).toBe(false);
    expect(dockShown({ inCall: false, attempted: true, phase: 'error' })).toBe(true);
    expect(dockShown({ inCall: false, attempted: true, phase: 'ended' })).toBe(true);
    expect(dockShown({ inCall: false, attempted: true, phase: 'idle' })).toBe(false);
    expect(dockShown({ inCall: false, attempted: false, phase: 'error' })).toBe(false);
    expect(dockShown({ inCall: false, attempted: false, phase: 'ended' })).toBe(false);
  });

  it('describeCallError: a fetch failure in plain words, anything else verbatim', () => {
    expect(describeCallError('Failed to fetch')).toBe('the server could not be reached');
    expect(describeCallError('NetworkError when attempting to fetch resource.')).toBe('the server could not be reached');
    expect(describeCallError('Not a participant')).toBe('Not a participant');
    expect(describeCallError('  ')).toBe('something went wrong');
  });

  it('callErrorBanner: a join that never connected says so with Try again; a dropped call is Lost the call with Rejoin', () => {
    expect(callErrorBanner('Failed to fetch', false)).toEqual({ title: "Couldn't join the call — the server could not be reached", retryLabel: 'Try again' });
    expect(callErrorBanner('the media server stopped answering', true)).toEqual({ title: 'Lost the call — the media server stopped answering', retryLabel: 'Rejoin' });
    expect(callErrorBanner('Lost the call — the socket closed', true).title).toBe('Lost the call — the socket closed');
  });
});
