// useVideoCall.endCall-payload.test.ts
//
// Contract: platform-api `POST /api/video/sessions/:sid/end` requires
// `participantId` in the body to fire the LVS DELETE-participant reap.
// Without it, the server falls through to a userId-keyed removal that
// skips the LVS call, leaving the user's IVS stream slot held until
// ICE consent times out (~30s). See hub#1281 + handoff #444.
//
// This test pins both end-paths to that contract:
//   1. Explicit endCall() — fetch payload includes participantId.
//   2. beforeunload sendBeacon — Blob payload includes participantId.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { useVideoCall } from '../useVideoCall';

function makeOptions(over: Partial<Parameters<typeof useVideoCall>[0]> = {}) {
    return {
        documentId: 'lobby-test',
        idToken: 'tok',
        meta: null,
        updateMeta: vi.fn(),
        sendMessage: vi.fn(),
        displayName: 'Tester',
        ...over,
    };
}

function jsonResponse(body: unknown, init: ResponseInit = {}) {
    return new Response(JSON.stringify(body), {
        status: init.status ?? 200,
        headers: { 'Content-Type': 'application/json', ...(init.headers ?? {}) },
    });
}

beforeEach(() => {
    vi.stubEnv('VITE_PLATFORM_API_URL', 'http://platform-api.test');
});

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});

describe('useVideoCall — endCall payload contract', () => {
    it('endCall() POSTs { participantId } so platform-api can reap LVS slot', async () => {
        const fetchSpy = vi.spyOn(globalThis, 'fetch' as any).mockImplementation((async (
            input: RequestInfo | URL,
        ) => {
            const url = String(input);
            if (url.endsWith('/sessions')) {
                return jsonResponse({ sessionId: 'sess-A' });
            }
            if (url.endsWith('/sessions/sess-A/join')) {
                return jsonResponse({ token: 'tok-A', participantId: 'pid-A', userId: 'u-A' });
            }
            return jsonResponse({});
        }) as typeof fetch);

        const opts = makeOptions();
        const { result } = renderHook(() => useVideoCall(opts));

        await act(async () => {
            await result.current.startCall();
        });
        await waitFor(() => expect(result.current.callState).toBe('active'));
        expect(result.current.participantId).toBe('pid-A');

        await act(async () => {
            await result.current.endCall();
        });

        const endCallInvocation = fetchSpy.mock.calls.find(([url]) =>
            String(url).endsWith('/sessions/sess-A/end'),
        );
        expect(endCallInvocation, 'endCall must POST to /sessions/:sid/end').toBeTruthy();

        const body = JSON.parse(String((endCallInvocation![1] as RequestInit).body));
        expect(body.participantId).toBe('pid-A');
        // Legacy fallback retained for unbumped servers; remove once platform-api ≥7210ca4 is pinned.
        expect(body.userId).toBe('u-A');
    });

    it('beforeunload sendBeacon Blob also carries participantId', async () => {
        vi.spyOn(globalThis, 'fetch' as any).mockImplementation((async (
            input: RequestInfo | URL,
        ) => {
            const url = String(input);
            if (url.endsWith('/sessions')) return jsonResponse({ sessionId: 'sess-B' });
            if (url.endsWith('/sessions/sess-B/join'))
                return jsonResponse({ token: 'tok-B', participantId: 'pid-B', userId: 'u-B' });
            return jsonResponse({});
        }) as typeof fetch);

        const beaconCalls: Array<{ url: string; blob: Blob }> = [];
        const beaconSpy = vi.fn((url: string | URL, data?: BodyInit | null) => {
            beaconCalls.push({ url: String(url), blob: data as Blob });
            return true;
        });
        Object.defineProperty(navigator, 'sendBeacon', {
            configurable: true,
            value: beaconSpy,
        });

        const opts = makeOptions();
        const { result } = renderHook(() => useVideoCall(opts));
        await act(async () => {
            await result.current.startCall();
        });
        await waitFor(() => expect(result.current.participantId).toBe('pid-B'));

        // Simulate tab close — same handler that the hook registers.
        window.dispatchEvent(new Event('beforeunload'));

        expect(beaconCalls).toHaveLength(1);
        expect(beaconCalls[0].url).toMatch(/\/sessions\/sess-B\/end$/);
        const parsed = JSON.parse(await beaconCalls[0].blob.text());
        expect(parsed.participantId).toBe('pid-B');
        expect(parsed.userId).toBe('u-B');
    });
});
