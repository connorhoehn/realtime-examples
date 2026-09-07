// The two-axis mapping is the design decision of this feature: Suggesting is a
// sub-state of the editor surface, not a fourth ViewMode. These tests exist so
// that "just add 'suggesting' to ViewMode" goes red instead of shipping a pill
// that reads Suggesting over a read-only document.

import { describe, it, expect } from 'vitest';
import { authoringModeOf, transitionTo } from '../authoringMode';

describe('authoringModeOf', () => {
  it('is Editing on the editor surface with tracking off', () => {
    expect(authoringModeOf('editor', false)).toBe('editing');
  });

  it('is Suggesting on the editor surface with tracking on', () => {
    expect(authoringModeOf('editor', true)).toBe('suggesting');
  });

  // The reader cannot type, so what typing WOULD do is not a question the
  // suggestion flag gets to answer there.
  it('is Viewing in the reader whatever the suggestion flag says', () => {
    expect(authoringModeOf('reader', false)).toBe('viewing');
    expect(authoringModeOf('reader', true)).toBe('viewing');
  });

  it('does not invent a fourth value for the ack workflow', () => {
    expect(authoringModeOf('ack', false)).toBe('editing');
    expect(authoringModeOf('ack', true)).toBe('suggesting');
  });
});

describe('transitionTo', () => {
  it('Editing -> Suggesting only flips tracking', () => {
    expect(transitionTo('suggesting', 'editor')).toEqual({ viewMode: 'editor', suggesting: true });
  });

  it('Suggesting -> Editing only flips tracking back', () => {
    expect(transitionTo('editing', 'editor')).toEqual({ viewMode: 'editor', suggesting: false });
  });

  // The bug this prevents: leaving Suggesting for Viewing without clearing the
  // flag, so returning to the editor silently tracks the next thing you type.
  it('Viewing clears tracking as well as changing surface', () => {
    expect(transitionTo('viewing', 'editor')).toEqual({ viewMode: 'reader', suggesting: false });
  });

  // And its mirror: choosing Suggesting from the reader has to bring you back
  // to a surface you can actually type on.
  it('Viewing -> Suggesting returns to the editor AND turns tracking on', () => {
    expect(transitionTo('suggesting', 'reader')).toEqual({ viewMode: 'editor', suggesting: true });
  });

  it('Viewing -> Editing returns to the editor with tracking off', () => {
    expect(transitionTo('editing', 'reader')).toEqual({ viewMode: 'editor', suggesting: false });
  });

  it('leaves the ack surface rather than tracking changes inside it', () => {
    expect(transitionTo('suggesting', 'ack')).toEqual({ viewMode: 'editor', suggesting: true });
  });
});
