// useActiveCallResume.test.ts
//
// Unit-tests for the resume-call hook. Stubs fetch + the WS message bus.
//
// UX audit 2026-08-24 — the hook now (1) VALIDATES a resume candidate
// against CallService's `status` query before surfacing it (stale index
// entries must never render the dialog's click-shield), and (2) makes
// dismissal DURABLE: localStorage + a server-side `forget`. The gates
// below pin both behaviors, including the "fresh session can't
// resurrect a dismissed call" journey and the asymmetry between
// dismiss() (durable) and the accepted-echo/suppress paths (session-
// scoped, so refresh-mid-call can still offer resume).

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { useActiveCallResume, type ResumableCall } from '../useActiveCallResume';

// Patch VITE_WS_URL so getGatewayHttpBase() returns a usable base.
beforeEach(() => {
    vi.stubEnv('VITE_WS_URL', 'ws://gateway.test:8080');
    window.localStorage.clear();
});

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});

function makeResumeCall(over: Partial<ResumableCall> = {}): ResumableCall {
    return {
        callId: 'call-1',
        lobbyName: 'dm:bob|hank',
        callerId: 'bob',
        callerName: 'Bob Johnson',
        startedAt: new Date(Date.now() - 5000).toISOString(),
        durationMs: 5000,
        participantUserIds: ['bob'],
        participantNames: ['Bob Johnson'],
        ...over,
    };
}

/**
 * WS bus stub + a status-query auto-responder. `statusReply` controls
 * what the fake CallService answers for `action:'status'`:
 *   'live'   → active:true with the queried lobby's candidate callId
 *   'stale'  → active:false
 *   'silent' → no reply at all (validation must time out → fail closed)
 */
function makeBus(statusReply: 'live' | 'stale' | 'silent', liveCallId = 'call-1') {
    const handlers: Array<(m: any) => void> = [];
    const sent: Array<Record<string, unknown>> = [];
    const onMessage = (h: (m: any) => void) => {
        handlers.push(h);
        return () => {
            const i = handlers.indexOf(h);
            if (i >= 0) handlers.splice(i, 1);
        };
    };
    const emit = (m: any) => [...handlers].forEach((h) => h(m));
    const sendMessage = (msg: Record<string, unknown>) => {
        sent.push(msg);
        if (msg.action === 'status' && statusReply !== 'silent') {
            const lobbyName = msg.lobbyName;
            setTimeout(() => {
                emit({
                    type: 'call',
                    action: 'active-call',
                    data: statusReply === 'live'
                        ? { lobbyName, active: true, callId: liveCallId }
                        : { lobbyName, active: false },
                    timestamp: new Date().toISOString(),
                });
            }, 0);
        }
    };
    return { onMessage, emit, sendMessage, sent };
}

function mount(bus: ReturnType<typeof makeBus>, over: Record<string, unknown> = {}) {
    return renderHook(() =>
        useActiveCallResume({
            idToken: 'token-x',
            localUserId: 'hank',
            onMessage: bus.onMessage,
            sendMessage: bus.sendMessage,
            initialDelayMs: 0,
            validateTimeoutMs: 200,
            ...(over as object),
        }),
    );
}

describe('useActiveCallResume', () => {
    it('returns null when idToken is missing (no fetch)', () => {
        const fetchSpy = vi.spyOn(globalThis, 'fetch' as any);
        const bus = makeBus('live');
        const { result } = mount(bus, { idToken: null });
        expect(result.current.activeCall).toBeNull();
        expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('surfaces the first call AFTER live-validation succeeds', async () => {
        const call = makeResumeCall();
        vi.spyOn(globalThis, 'fetch' as any).mockResolvedValue({
            ok: true,
            json: async () => ({ calls: [call] }),
        } as any);
        const bus = makeBus('live');

        const { result } = mount(bus);
        await waitFor(() => expect(result.current.activeCall).not.toBeNull());
        expect(result.current.activeCall?.callId).toBe('call-1');
        expect(result.current.durationMs).toBe(5000);
        // It really did validate over WS.
        expect(bus.sent.some((m) => m.action === 'status' && m.lobbyName === call.lobbyName)).toBe(true);
    });

    it('GATE (finding 1): a STALE call (status → active:false) never surfaces and is durably dismissed', async () => {
        const call = makeResumeCall();
        vi.spyOn(globalThis, 'fetch' as any).mockResolvedValue({
            ok: true,
            json: async () => ({ calls: [call] }),
        } as any);
        const bus = makeBus('stale');

        const { result } = mount(bus);
        // Give fetch + validation round-trip time to settle.
        await waitFor(() => {
            expect(bus.sent.some((m) => m.action === 'forget' && m.callId === 'call-1')).toBe(true);
        });
        expect(result.current.activeCall).toBeNull();
        // Durable: localStorage remembers the dismissal.
        const stored = JSON.parse(window.localStorage.getItem('calls:resume-dismissed:v1') ?? '{}');
        expect(Object.keys(stored)).toContain('call-1');
    });

    it('GATE (finding 1): a lobby whose live call is a DIFFERENT callId is treated as stale', async () => {
        const call = makeResumeCall();
        vi.spyOn(globalThis, 'fetch' as any).mockResolvedValue({
            ok: true,
            json: async () => ({ calls: [call] }),
        } as any);
        const bus = makeBus('live', 'some-other-call');

        const { result } = mount(bus);
        await waitFor(() => {
            expect(bus.sent.some((m) => m.action === 'forget' && m.callId === 'call-1')).toBe(true);
        });
        expect(result.current.activeCall).toBeNull();
    });

    it('GATE (finding 1): no status reply → fail CLOSED (no dialog), but NOT durably dismissed', async () => {
        const call = makeResumeCall();
        vi.spyOn(globalThis, 'fetch' as any).mockResolvedValue({
            ok: true,
            json: async () => ({ calls: [call] }),
        } as any);
        const bus = makeBus('silent');

        const { result } = mount(bus);
        await new Promise((r) => setTimeout(r, 350)); // > validateTimeoutMs
        expect(result.current.activeCall).toBeNull();
        // Not burned: a later fetch may retry once the WS is healthy.
        expect(bus.sent.some((m) => m.action === 'forget')).toBe(false);
        expect(window.localStorage.getItem('calls:resume-dismissed:v1') ?? '{}').not.toContain('call-1');
    });

    it('GATE (finding 1): dismiss() is durable — a FRESH hook instance (new session) skips the callId', async () => {
        const call = makeResumeCall();
        vi.spyOn(globalThis, 'fetch' as any).mockResolvedValue({
            ok: true,
            json: async () => ({ calls: [call] }),
        } as any);
        const bus = makeBus('live');

        const first = mount(bus);
        await waitFor(() => expect(first.result.current.activeCall).not.toBeNull());
        act(() => first.result.current.dismiss());
        expect(first.result.current.activeCall).toBeNull();
        // Server told to forget.
        expect(bus.sent.some((m) => m.action === 'forget' && m.callId === 'call-1')).toBe(true);
        first.unmount();

        // "Fresh session": new hook instance, same localStorage.
        const bus2 = makeBus('live');
        const second = mount(bus2);
        await new Promise((r) => setTimeout(r, 100));
        expect(second.result.current.activeCall).toBeNull();
        second.unmount();
    });

    it('accepted-echo hides the dialog SESSION-ONLY (refresh-mid-call must still offer resume)', async () => {
        const call = makeResumeCall();
        vi.spyOn(globalThis, 'fetch' as any).mockResolvedValue({
            ok: true,
            json: async () => ({ calls: [call] }),
        } as any);
        const bus = makeBus('live');

        const first = mount(bus);
        await waitFor(() => expect(first.result.current.activeCall).not.toBeNull());
        act(() => {
            bus.emit({
                type: 'call',
                action: 'accepted',
                data: { callId: call.callId, callerId: 'bob' },
                timestamp: new Date().toISOString(),
            });
        });
        expect(first.result.current.activeCall).toBeNull();
        // NOT durable — no forget, no localStorage entry.
        expect(bus.sent.some((m) => m.action === 'forget')).toBe(false);
        first.unmount();

        // Simulated refresh: a fresh instance CAN surface the same call.
        const bus2 = makeBus('live');
        const second = mount(bus2);
        await waitFor(() => expect(second.result.current.activeCall).not.toBeNull());
        second.unmount();
    });

    it('suppress() hides without any durable memory', async () => {
        const call = makeResumeCall();
        vi.spyOn(globalThis, 'fetch' as any).mockResolvedValue({
            ok: true,
            json: async () => ({ calls: [call] }),
        } as any);
        const bus = makeBus('live');
        const { result } = mount(bus);
        await waitFor(() => expect(result.current.activeCall).not.toBeNull());
        act(() => result.current.suppress());
        expect(result.current.activeCall).toBeNull();
        expect(bus.sent.some((m) => m.action === 'forget')).toBe(false);
        expect(window.localStorage.getItem('calls:resume-dismissed:v1')).toBeNull();
    });

    it('ignores an unrelated call/accepted echo', async () => {
        const call = makeResumeCall();
        vi.spyOn(globalThis, 'fetch' as any).mockResolvedValue({
            ok: true,
            json: async () => ({ calls: [call] }),
        } as any);
        const bus = makeBus('live');

        const { result } = mount(bus);
        await waitFor(() => expect(result.current.activeCall).not.toBeNull());

        act(() => {
            bus.emit({
                type: 'call',
                action: 'accepted',
                data: { callId: 'unrelated-call', callerId: 'stranger' },
                timestamp: new Date().toISOString(),
            });
        });
        expect(result.current.activeCall).not.toBeNull();
    });

    it('returns null when the response has no calls', async () => {
        vi.spyOn(globalThis, 'fetch' as any).mockResolvedValue({
            ok: true,
            json: async () => ({ calls: [] }),
        } as any);
        const bus = makeBus('live');
        const { result } = mount(bus);
        await new Promise((r) => setTimeout(r, 20));
        expect(result.current.activeCall).toBeNull();
    });

    it('does not surface when fetch returns a non-OK status', async () => {
        vi.spyOn(globalThis, 'fetch' as any).mockResolvedValue({
            ok: false,
            status: 401,
            json: async () => ({}),
        } as any);
        const bus = makeBus('live');
        const { result } = mount(bus);
        await new Promise((r) => setTimeout(r, 20));
        expect(result.current.activeCall).toBeNull();
    });

    // A15 — a resume fetch that goes out just after this tab starts/accepts a
    // call returns that very call. It must not wait behind the overlay and
    // pop "Reconnect to your call?" once the user hangs up.
    it('GATE (A15): a live candidate on the lobby this tab is on never surfaces', async () => {
        const call = makeResumeCall();
        vi.spyOn(globalThis, 'fetch' as any).mockResolvedValue({ ok: true, json: async () => ({ calls: [call] }) } as any);
        const bus = makeBus('live');
        let lobby: string | null = call.lobbyName;
        const { result, rerender } = renderHook(() => useActiveCallResume({
            idToken: 'token-x', localUserId: 'hank', onMessage: bus.onMessage, sendMessage: bus.sendMessage,
            initialDelayMs: 0, validateTimeoutMs: 200, currentLobbyName: lobby,
        }));
        await waitFor(() => expect(bus.sent.some((m) => m.action === 'status')).toBe(true));
        await new Promise((r) => setTimeout(r, 20));
        expect(result.current.activeCall).toBeNull();
        // Hang up: the dialog must still not appear.
        lobby = null;
        rerender();
        expect(result.current.activeCall).toBeNull();
        // Session-only: nothing durable, no server forget.
        expect(bus.sent.some((m) => m.action === 'forget')).toBe(false);
        expect(window.localStorage.getItem('calls:resume-dismissed:v1') ?? '').not.toContain(call.callId);
    });

    it('GATE (A15): a surfaced candidate is cleared when this tab joins its lobby, and stays cleared after', async () => {
        const call = makeResumeCall();
        vi.spyOn(globalThis, 'fetch' as any).mockResolvedValue({ ok: true, json: async () => ({ calls: [call] }) } as any);
        const bus = makeBus('live');
        let lobby: string | null = null;
        const { result, rerender } = renderHook(() => useActiveCallResume({
            idToken: 'token-x', localUserId: 'hank', onMessage: bus.onMessage, sendMessage: bus.sendMessage,
            initialDelayMs: 0, validateTimeoutMs: 200, currentLobbyName: lobby,
        }));
        await waitFor(() => expect(result.current.activeCall?.callId).toBe('call-1'));
        lobby = call.lobbyName;
        rerender();
        expect(result.current.activeCall).toBeNull();
        lobby = null;
        rerender();
        expect(result.current.activeCall).toBeNull();
        expect(bus.sent.some((m) => m.action === 'forget')).toBe(false);
    });
});
