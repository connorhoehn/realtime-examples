// ResumeCallController.test.tsx
//
// UX audit 2026-08-24 (finding 2) — identity gates for the resume dialog:
//   - the participant list NEVER contains the local user;
//   - the "You were in a call with X" label never names the local user
//     (when the local user was the caller it describes the other side);
//   - raw machine ids (`dev-carol`, UUIDs) never render — they resolve
//     via presence or collapse to "Someone".

import { describe, it, expect, vi } from 'vitest';
import { render } from '@testing-library/react';
import { ResumeCallController } from '../ResumeCallController';
import type { ResumableCall } from '../../../hooks/useActiveCallResume';

// Capture the props handed to the ui-components dialog.
const dialogProps: any[] = [];
vi.mock('@connorhoehn/ui-components/shared', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
    ResumeCallDialog: (props: any) => {
        dialogProps.push(props);
        return null;
    },
}));

let mockActiveCall: ResumableCall | null = null;
vi.mock('../../../hooks/useActiveCallResume', () => ({
    useActiveCallResume: () => ({
        activeCall: mockActiveCall,
        durationMs: 1000,
        dismiss: vi.fn(),
        suppress: vi.fn(),
        loading: false,
        refetch: vi.fn(),
    }),
}));

function renderController(userId: string, resolve?: (uid: string) => string | null) {
    dialogProps.length = 0;
    render(
        <ResumeCallController
            idToken="tok"
            userId={userId}
            onMessage={() => () => { /* */ }}
            sendMessage={() => { /* */ }}
            openHangout={() => { /* */ }}
            hangoutOpen={false}
            resolveDisplayName={resolve}
        />,
    );
    return dialogProps[dialogProps.length - 1];
}

describe('ResumeCallController — identity hygiene', () => {
    it('GATE: filters SELF out of the participant list', () => {
        mockActiveCall = {
            callId: 'c1', lobbyName: 'global-hangout', callerId: 'dev-carol',
            callerName: 'Carol Chen', startedAt: new Date().toISOString(), durationMs: 1000,
            // Server leaked the local user into the participants row.
            participantUserIds: ['dev-hank', 'dev-carol'],
            participantNames: ['Hank Anderson', 'Carol Chen'],
        };
        const props = renderController('dev-hank');
        expect(props.participants.map((p: any) => p.userId)).toEqual(['dev-carol']);
        expect(props.participants.map((p: any) => p.name)).toEqual(['Carol Chen']);
    });

    it('GATE: when the LOCAL user was the caller, the label names the OTHERS, not self', () => {
        mockActiveCall = {
            callId: 'c1', lobbyName: 'dm:dev-carol:dev-hank', callerId: 'dev-hank',
            callerName: 'Hank Anderson', // self! must not render as counterparty
            startedAt: new Date().toISOString(), durationMs: 1000,
            participantUserIds: ['dev-carol'],
            participantNames: ['dev-carol'],
        };
        const props = renderController('dev-hank', (uid) => (uid === 'dev-carol' ? 'Carol Chen' : null));
        expect(props.callerName).toBe('Carol Chen');
        expect(props.callerName).not.toContain('Hank');
    });

    it('GATE: raw dev-ids resolve via presence; unresolvable raw ids collapse to "Someone"', () => {
        mockActiveCall = {
            callId: 'c1', lobbyName: 'global-hangout', callerId: 'dev-bob',
            callerName: null, startedAt: new Date().toISOString(), durationMs: 1000,
            participantUserIds: ['dev-carol', 'dev-ghost', '7f3e2a1b-1234-5678-9abc-def012345678'],
            participantNames: ['dev-carol', 'dev-ghost', '7f3e2a1b-1234-5678-9abc-def012345678'],
        };
        const props = renderController('dev-hank', (uid) => (uid === 'dev-carol' ? 'Carol Chen' : null));
        const names = props.participants.map((p: any) => p.name);
        expect(names).toEqual(['Carol Chen', 'Someone', 'Someone']);
        // Nothing that looks like a raw id may appear anywhere.
        for (const n of names) {
            expect(n).not.toMatch(/^dev-/);
            expect(n).not.toMatch(/^[0-9a-f]{8}-/i);
        }
    });

    it('multi-party self-caller label composes the other names', () => {
        mockActiveCall = {
            callId: 'c1', lobbyName: 'global-hangout', callerId: 'dev-hank',
            callerName: 'Hank Anderson', startedAt: new Date().toISOString(), durationMs: 1000,
            participantUserIds: ['dev-carol', 'dev-bob'],
            participantNames: ['Carol Chen', 'Bob Johnson'],
        };
        const props = renderController('dev-hank');
        expect(props.callerName).toBe('Carol Chen & Bob Johnson');
    });
});

describe('ResumeCallController — Reconnect rejoins the same call (A16)', () => {
    it('re-registers with `accepted` for the call id and opens the session speaking for it', () => {
        mockActiveCall = {
            callId: 'call-orig-1',
            lobbyName: 'dm:dev-carol:dev-hank',
            callerId: 'dev-hank',
            callerName: 'Hank Anderson',
            participantUserIds: ['dev-hank', 'dev-carol'],
            participantNames: ['Hank Anderson', 'Carol Johnson'],
        } as unknown as ResumableCall;
        const sendMessage = vi.fn();
        const openHangout = vi.fn();
        dialogProps.length = 0;
        render(
            <ResumeCallController
                idToken="tok"
                userId="dev-carol"
                onMessage={() => () => { /* */ }}
                sendMessage={sendMessage}
                openHangout={openHangout}
                hangoutOpen={false}
            />,
        );
        dialogProps[dialogProps.length - 1].onReconnect();
        expect(sendMessage).toHaveBeenCalledWith({
            service: 'call',
            action: 'accepted',
            callId: 'call-orig-1',
            callerId: 'dev-carol',
            targetUserIds: ['dev-hank'],
            lobbyName: 'dm:dev-carol:dev-hank',
        });
        expect(openHangout).toHaveBeenCalledWith('dm:dev-carol:dev-hank', [], [], false, true, undefined, undefined, undefined, 'call-orig-1');
    });
});
