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

  it.each(['agent', 'terminal'] as const)('turns the compose box into the console in %s mode', (mode) => {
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

  it('sizes to the compose box rather than stretching to fill the column', () => {
    // This wraps the composer now, not the transcript+composer column — it
    // should hug its own content, not grow to fill whatever slot it sits in.
    render(<ChatColumnSurface mode="agent" working={false}><p>transcript</p></ChatColumnSurface>);
    expect(surface().className).toContain('shrink-0');
    expect(surface().className).not.toContain('h-full');
  });

  it('clips its console field to the composer\'s own rounded frame', () => {
    render(<ChatColumnSurface mode="agent" working={false}><p>transcript</p></ChatColumnSurface>);
    expect(surface().className).toContain('rounded-[var(--composer-radius,12px)]');
    expect(surface().className).toContain('overflow-hidden');
  });

  it('knows which modes are the dark ones', () => {
    expect(chatColumnIsDark('chat')).toBe(false);
    expect(chatColumnIsDark('agent')).toBe(true);
    expect(chatColumnIsDark('terminal')).toBe(true);
  });
});
