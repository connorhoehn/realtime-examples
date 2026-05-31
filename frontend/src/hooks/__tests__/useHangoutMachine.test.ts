// frontend/src/hooks/__tests__/useHangoutMachine.test.ts
//
// Exhaustive coverage of the 7-phase hangout state machine — every
// transition the overlay can drive through via (callState,
// connectionState, isJoined, sessionError). The tests serve as
// behavior pins so the recording-pill / banner / spotlight conditions
// that depend on `phase === 'live'` cannot be silently re-broken by a
// future ternary refactor.
//
// See hub#1262.

import { describe, it, expect } from 'vitest';
import { renderHook } from '@testing-library/react';
import {
    useHangoutMachine,
    callWidgetStateForPhase,
    type HangoutPhase,
} from '../useHangoutMachine';

function phase(args: Parameters<typeof useHangoutMachine>[0]): HangoutPhase {
    return renderHook(() => useHangoutMachine(args)).result.current;
}

describe('useHangoutMachine — derivation', () => {
    it('callState=idle → idle (regardless of transport)', () => {
        expect(phase({ callState: 'idle' })).toBe('idle');
        expect(phase({ callState: 'idle', isJoined: true, connectionState: 'connected' })).toBe('idle');
    });

    it('callState=creating → creating', () => {
        expect(phase({ callState: 'creating' })).toBe('creating');
    });

    it('callState=joining → joining', () => {
        expect(phase({ callState: 'joining' })).toBe('joining');
    });

    it('callState=error → failed (highest priority)', () => {
        expect(phase({ callState: 'error' })).toBe('failed');
        expect(phase({ callState: 'error', isJoined: true, connectionState: 'connected' })).toBe('failed');
    });

    it('callState=active + sessionError → failed', () => {
        expect(phase({ callState: 'active', sessionError: 'mic denied', isJoined: true, connectionState: 'connected' })).toBe('failed');
    });

    it('callState=active + connectionState=failed → failed', () => {
        expect(phase({ callState: 'active', connectionState: 'failed', isJoined: true })).toBe('failed');
    });

    it('callState=active + connectionState=reconnecting → reconnecting', () => {
        expect(phase({ callState: 'active', connectionState: 'reconnecting', isJoined: true })).toBe('reconnecting');
    });

    it('callState=active + isJoined=true + connectionState=connected → live', () => {
        expect(phase({ callState: 'active', connectionState: 'connected', isJoined: true })).toBe('live');
    });

    it('callState=active + isJoined=true + no connectionState → live (solo)', () => {
        expect(phase({ callState: 'active', isJoined: true })).toBe('live');
    });

    it('callState=active + isJoined=false → connecting', () => {
        expect(phase({ callState: 'active', isJoined: false, connectionState: 'connecting' })).toBe('connecting');
        expect(phase({ callState: 'active' })).toBe('connecting'); // no transport info yet
    });

    it('precedence — failed beats reconnecting', () => {
        // If connectionState somehow flips through failed AND reconnecting in the
        // same render, failed wins (terminal).
        expect(phase({ callState: 'active', connectionState: 'failed' })).toBe('failed');
    });

    it('precedence — sessionError beats connectionState=connected', () => {
        expect(phase({ callState: 'active', connectionState: 'connected', isJoined: true, sessionError: 'WHIP failed' })).toBe('failed');
    });
});

describe('callWidgetStateForPhase — map to <CallWidget state>', () => {
    it('maps every phase to a non-undefined widget state', () => {
        const phases: HangoutPhase[] = ['idle', 'creating', 'joining', 'connecting', 'live', 'reconnecting', 'failed'];
        for (const p of phases) {
            expect(callWidgetStateForPhase(p)).toBeDefined();
        }
    });

    it('creating/joining/connecting → connecting (widget shows spinner)', () => {
        expect(callWidgetStateForPhase('creating')).toBe('connecting');
        expect(callWidgetStateForPhase('joining')).toBe('connecting');
        expect(callWidgetStateForPhase('connecting')).toBe('connecting');
    });

    it('live/reconnecting → active (widget shows full chrome — reconnecting overlays its own banner)', () => {
        expect(callWidgetStateForPhase('live')).toBe('active');
        expect(callWidgetStateForPhase('reconnecting')).toBe('active');
    });

    it('failed → ended (widget collapses to dismissable error state)', () => {
        expect(callWidgetStateForPhase('failed')).toBe('ended');
    });

    it('idle → idle (widget unrenders)', () => {
        expect(callWidgetStateForPhase('idle')).toBe('idle');
    });
});

describe('useHangoutMachine — memoization', () => {
    it('returns the same phase reference when inputs are unchanged', () => {
        const { result, rerender } = renderHook(({ args }) => useHangoutMachine(args), {
            initialProps: {
                args: { callState: 'active' as const, isJoined: true, connectionState: 'connected' as const },
            },
        });
        const first = result.current;
        rerender({
            args: { callState: 'active' as const, isJoined: true, connectionState: 'connected' as const },
        });
        // Strings — useMemo returns the same primitive value, used for diffing in effects.
        expect(result.current).toBe(first);
    });
});
