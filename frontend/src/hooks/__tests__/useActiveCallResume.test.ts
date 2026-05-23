// useActiveCallResume.test.ts
//
// Unit-tests for the resume-call hook. Stubs fetch + the WS message bus.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { useActiveCallResume, type ResumableCall } from '../useActiveCallResume';

// Patch VITE_WS_URL so getGatewayHttpBase() returns a usable base.
beforeEach(() => {
    vi.stubEnv('VITE_WS_URL', 'ws://gateway.test:8080');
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

function makeOnMessage() {
    const handlers: Array<(m: any) => void> = [];
    const onMessage = (h: (m: any) => void) => {
        handlers.push(h);
        return () => {
            const i = handlers.indexOf(h);
            if (i >= 0) handlers.splice(i, 1);
        };
    };
    return {
        onMessage,
        emit: (m: any) => handlers.forEach((h) => h(m)),
    };
}

describe('useActiveCallResume', () => {
    it('returns null when idToken is missing (no fetch)', () => {
        const fetchSpy = vi.spyOn(globalThis, 'fetch' as any);
        const bus = makeOnMessage();
        const { result } = renderHook(() =>
            useActiveCallResume({
                idToken: null,
                localUserId: 'hank',
                onMessage: bus.onMessage,
                initialDelayMs: 0,
            }),
        );
        expect(result.current.activeCall).toBeNull();
        expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('surfaces the first call from the response', async () => {
        const call = makeResumeCall();
        vi.spyOn(globalThis, 'fetch' as any).mockResolvedValue({
            ok: true,
            json: async () => ({ calls: [call] }),
        } as any);
        const bus = makeOnMessage();

        const { result } = renderHook(() =>
            useActiveCallResume({
                idToken: 'token-x',
                localUserId: 'hank',
                onMessage: bus.onMessage,
                initialDelayMs: 0,
            }),
        );
        await waitFor(() => expect(result.current.activeCall).not.toBeNull());
        expect(result.current.activeCall?.callId).toBe('call-1');
        expect(result.current.durationMs).toBe(5000);
    });

    it('returns null when the response has no calls', async () => {
        vi.spyOn(globalThis, 'fetch' as any).mockResolvedValue({
            ok: true,
            json: async () => ({ calls: [] }),
        } as any);
        const bus = makeOnMessage();
        const { result } = renderHook(() =>
            useActiveCallResume({
                idToken: 'token-x',
                localUserId: 'hank',
                onMessage: bus.onMessage,
                initialDelayMs: 0,
            }),
        );
        // Allow the fetch to settle.
        await new Promise((r) => setTimeout(r, 20));
        expect(result.current.activeCall).toBeNull();
    });

    it('dismiss() hides the dialog and prevents re-surfacing the same callId', async () => {
        const call = makeResumeCall();
        const fetchSpy = vi.spyOn(globalThis, 'fetch' as any).mockResolvedValue({
            ok: true,
            json: async () => ({ calls: [call] }),
        } as any);
        const bus = makeOnMessage();

        const { result } = renderHook(() =>
            useActiveCallResume({
                idToken: 'token-x',
                localUserId: 'hank',
                onMessage: bus.onMessage,
                initialDelayMs: 0,
            }),
        );
        await waitFor(() => expect(result.current.activeCall).not.toBeNull());
        act(() => result.current.dismiss());
        expect(result.current.activeCall).toBeNull();

        // Refetch — same callId comes back; should stay dismissed.
        await act(async () => {
            result.current.refetch();
        });
        await new Promise((r) => setTimeout(r, 20));
        expect(result.current.activeCall).toBeNull();
        expect(fetchSpy).toHaveBeenCalled();
    });

    it('auto-dismisses on WS call/accepted matching the resumable callId', async () => {
        const call = makeResumeCall();
        vi.spyOn(globalThis, 'fetch' as any).mockResolvedValue({
            ok: true,
            json: async () => ({ calls: [call] }),
        } as any);
        const bus = makeOnMessage();

        const { result } = renderHook(() =>
            useActiveCallResume({
                idToken: 'token-x',
                localUserId: 'hank',
                onMessage: bus.onMessage,
                initialDelayMs: 0,
            }),
        );
        await waitFor(() => expect(result.current.activeCall).not.toBeNull());

        act(() => {
            bus.emit({
                type: 'call',
                action: 'accepted',
                data: { callId: call.callId, callerId: 'bob' },
                timestamp: new Date().toISOString(),
            });
        });
        expect(result.current.activeCall).toBeNull();
    });

    it('ignores an unrelated call/accepted echo', async () => {
        const call = makeResumeCall();
        vi.spyOn(globalThis, 'fetch' as any).mockResolvedValue({
            ok: true,
            json: async () => ({ calls: [call] }),
        } as any);
        const bus = makeOnMessage();

        const { result } = renderHook(() =>
            useActiveCallResume({
                idToken: 'token-x',
                localUserId: 'hank',
                onMessage: bus.onMessage,
                initialDelayMs: 0,
            }),
        );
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

    it('does not surface when fetch returns a non-OK status', async () => {
        vi.spyOn(globalThis, 'fetch' as any).mockResolvedValue({
            ok: false,
            status: 401,
            json: async () => ({}),
        } as any);
        const bus = makeOnMessage();
        const { result } = renderHook(() =>
            useActiveCallResume({
                idToken: 'token-x',
                localUserId: 'hank',
                onMessage: bus.onMessage,
                initialDelayMs: 0,
            }),
        );
        await new Promise((r) => setTimeout(r, 20));
        expect(result.current.activeCall).toBeNull();
    });
});
