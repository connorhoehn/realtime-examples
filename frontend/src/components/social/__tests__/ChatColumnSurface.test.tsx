import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChatColumnSurface, chatColumnIsDark } from '../ChatColumnSurface';

afterEach(() => vi.useRealTimers());

function surface() {
  return screen.getByTestId('chat-column-surface');
}

describe('the chat column backdrop follows the composer mode', () => {
  it('leaves Chat on the ordinary light surface with the field switched off', () => {
    render(<ChatColumnSurface mode="chat" working={false}><p>transcript</p></ChatColumnSurface>);

    expect(surface()).toHaveAttribute('data-mode', 'chat');
    expect(surface()).toHaveAttribute('data-console', 'false');
    expect(surface()).not.toHaveAttribute('data-theme');
    expect(screen.getByTestId('chat-column-surface-particles')).toHaveAttribute('data-active', 'false');
    expect(screen.getByText('transcript')).toBeInTheDocument();
  });

  it.each(['agent', 'terminal'] as const)('turns the whole column into the console in %s mode', (mode) => {
    render(<ChatColumnSurface mode={mode} working={false}><p>transcript</p></ChatColumnSurface>);

    expect(surface()).toHaveAttribute('data-mode', mode);
    expect(surface()).toHaveAttribute('data-console', 'true');
    // The subtree theme switch is what darkens every composite in the column
    // without any of them knowing about agent mode.
    expect(surface()).toHaveAttribute('data-theme', 'dark');
    expect(screen.getByTestId('chat-column-surface-particles')).toHaveAttribute('data-active', 'true');
    // Layout is identical in both states: the children are the same children.
    expect(screen.getByText('transcript')).toBeInTheDocument();
    expect(chatColumnIsDark(mode)).toBe(true);
  });

  it('passes `working` down so the field is denser while a loop is mid-flight', () => {
    const view = render(<ChatColumnSurface mode="agent" working={false}><p>transcript</p></ChatColumnSurface>);
    expect(surface()).toHaveAttribute('data-working', 'false');

    view.rerender(<ChatColumnSurface mode="agent" working><p>transcript</p></ChatColumnSurface>);
    expect(surface()).toHaveAttribute('data-working', 'true');
  });

  it('holds the dark palette through the crossfade back to Chat', () => {
    vi.useFakeTimers();
    const view = render(<ChatColumnSurface mode="agent" working={false}><p>transcript</p></ChatColumnSurface>);
    view.rerender(<ChatColumnSurface mode="chat" working={false}><p>transcript</p></ChatColumnSurface>);

    // Still dark on the frame the mode changes: a column that goes white while
    // the star field is still fading out flashes.
    expect(surface()).toHaveAttribute('data-theme', 'dark');
    act(() => { vi.advanceTimersByTime(400); });
    expect(surface()).not.toHaveAttribute('data-theme');
  });

  it('fills the slot it sits in rather than only the height of the transcript', () => {
    // The slot is a plain block, so `flex-1` alone grows nothing there. It did
    // not matter while this wrapper painted nothing; it is the difference
    // between a console and a dark box with white under it now that it does.
    render(<ChatColumnSurface mode="agent" working={false}><p>transcript</p></ChatColumnSurface>);
    expect(surface().className).toContain('h-full');
  });

  it('knows which modes are the dark ones', () => {
    expect(chatColumnIsDark('chat')).toBe(false);
    expect(chatColumnIsDark('agent')).toBe(true);
    expect(chatColumnIsDark('terminal')).toBe(true);
  });
});
