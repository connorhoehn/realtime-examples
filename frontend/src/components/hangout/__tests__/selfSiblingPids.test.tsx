// frontend/src/components/hangout/__tests__/selfSiblingPids.test.tsx
//
// Regression tests for the `selfSiblingPids` leak — see selfSiblingPids.ts
// for the full bug rationale. Previously the set only ever grew (each
// participant-state from a sibling tab appended a pid; nothing reaped
// closed siblings), so long-lived sessions with rejoining sibling tabs
// accumulated phantom-pid entries indefinitely. The fix exposes two pure
// reducers + a lifecycle reset; these tests pin the reducer behavior.

import { describe, it, expect } from 'vitest';
import { addSiblingPid, removeSiblingPidsForCall } from '../selfSiblingPids';

describe('selfSiblingPids reducers', () => {
  describe('addSiblingPid', () => {
    it('adds a new pid → callId mapping', () => {
      const before = new Map<string, string>();
      const after = addSiblingPid(before, 'pid-1', 'call-A');
      expect(after.get('pid-1')).toBe('call-A');
      // immutability: previous map untouched.
      expect(before.has('pid-1')).toBe(false);
    });

    it('returns the same reference when the mapping is unchanged', () => {
      const before = new Map([['pid-1', 'call-A']]);
      const after = addSiblingPid(before, 'pid-1', 'call-A');
      expect(after).toBe(before);
    });

    it('overwrites the callId when the same pid is re-broadcast with a different call', () => {
      const before = new Map([['pid-1', 'call-A']]);
      const after = addSiblingPid(before, 'pid-1', 'call-B');
      expect(after).not.toBe(before);
      expect(after.get('pid-1')).toBe('call-B');
    });
  });

  describe('removeSiblingPidsForCall', () => {
    it('removes every pid associated with the leaving callId', () => {
      // Two sibling tabs of Hank — tab1 in call-A, tab2 in call-B.
      const before = new Map([
        ['pid-tab1', 'call-A'],
        ['pid-tab2', 'call-B'],
      ]);
      const after = removeSiblingPidsForCall(before, 'call-A');
      expect(after.has('pid-tab1')).toBe(false);
      expect(after.get('pid-tab2')).toBe('call-B');
    });

    it('handles a sibling tab that published multiple pids under one call (e.g. rejoined)', () => {
      // Same sibling tab rejoined → minted pid-tab1-v2, but pid-tab1
      // hasn't been reaped yet. Both share the sibling's callId.
      const before = new Map([
        ['pid-tab1', 'call-A'],
        ['pid-tab1-v2', 'call-A'],
        ['pid-tab2', 'call-B'],
      ]);
      const after = removeSiblingPidsForCall(before, 'call-A');
      expect(after.size).toBe(1);
      expect(after.get('pid-tab2')).toBe('call-B');
    });

    it('returns the same reference when no entries match (no-op)', () => {
      const before = new Map([['pid-tab1', 'call-A']]);
      const after = removeSiblingPidsForCall(before, 'call-ZZZ');
      expect(after).toBe(before);
    });

    it('handles an empty map without throwing', () => {
      const before = new Map<string, string>();
      const after = removeSiblingPidsForCall(before, 'call-A');
      expect(after).toBe(before);
      expect(after.size).toBe(0);
    });
  });

  describe('combined add + remove flow (the actual leak scenario)', () => {
    it('add → remove → re-add yields a stable size (no unbounded growth)', () => {
      // Hank's sibling tab joins / leaves / rejoins 5 times. Pre-fix
      // this scenario grew the set by 1 each iteration; post-fix it
      // stabilises at exactly 1 entry per concurrent sibling.
      let state = new Map<string, string>();
      for (let i = 0; i < 5; i += 1) {
        state = addSiblingPid(state, `pid-rejoin-${i}`, `call-rejoin-${i}`);
        state = removeSiblingPidsForCall(state, `call-rejoin-${i}`);
      }
      expect(state.size).toBe(0);
    });

    it('preserves other siblings when one specific sibling leaves', () => {
      let state = new Map<string, string>();
      state = addSiblingPid(state, 'pid-A', 'call-A');
      state = addSiblingPid(state, 'pid-B', 'call-B');
      state = addSiblingPid(state, 'pid-C', 'call-C');
      state = removeSiblingPidsForCall(state, 'call-B');
      expect(state.size).toBe(2);
      expect(state.get('pid-A')).toBe('call-A');
      expect(state.get('pid-C')).toBe('call-C');
      expect(state.has('pid-B')).toBe(false);
    });
  });
});
