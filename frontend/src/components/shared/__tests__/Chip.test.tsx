import { describe, test, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import React from 'react';
import Chip from '../Chip';

// jsdom does not resolve CSS custom properties, so a tokenised style reads
// back as the literal `var(--color-x, #hex)` string. Asserting the token
// reference is also the stronger check: the fallback hex is only what shows
// when the theme fails to load, and pinning it would re-freeze the light
// palette these were converted away from.
// NOTE: the solid tones (saturated background + white text) and `purple` are
// intentionally NOT tokenised — see Chip.tsx. Solid chips read correctly in
// both themes as-is, and resolving them to a token would lighten the surface
// and drop white-on-colour contrast below the floor.
describe('Chip', () => {
  test('renders children', () => {
    render(<Chip>Running</Chip>);
    expect(screen.getByText('Running')).toBeInTheDocument();
  });

  test('default tone is neutral soft', () => {
    const { container } = render(<Chip>x</Chip>);
    const el = container.firstChild as HTMLElement;
    expect(el.style.background).toMatch(/^var\(--color-/);
    expect(el.style.color).toMatch(/^var\(--color-/);
  });

  test('success tone', () => {
    const { container } = render(<Chip tone="success">ok</Chip>);
    const el = container.firstChild as HTMLElement;
    expect(el.style.background).toMatch(/^var\(--color-/);
    expect(el.style.color).toMatch(/^var\(--color-/);
  });

  test('danger tone', () => {
    const { container } = render(<Chip tone="danger">err</Chip>);
    const el = container.firstChild as HTMLElement;
    expect(el.style.background).toMatch(/^var\(--color-/);
    expect(el.style.color).toMatch(/^var\(--color-/);
  });

  test('info tone', () => {
    const { container } = render(<Chip tone="info">run</Chip>);
    const el = container.firstChild as HTMLElement;
    expect(el.style.background).toMatch(/^var\(--color-/);
  });

  test('warning tone', () => {
    const { container } = render(<Chip tone="warning">wait</Chip>);
    const el = container.firstChild as HTMLElement;
    expect(el.style.background).toMatch(/^var\(--color-/);
  });

  test('caution tone', () => {
    const { container } = render(<Chip tone="caution">timeout</Chip>);
    const el = container.firstChild as HTMLElement;
    expect(el.style.background).toMatch(/^var\(--color-/);
    expect(el.style.color).toMatch(/^var\(--color-/);
  });

  // purple has no token family in ui-components, so it stays literal until one
  // exists. Pinned as literals ON PURPOSE: if someone adds --color-purple-*,
  // this test failing is the reminder to swap Chip over.
  test('purple tone is still literal (no token family exists)', () => {
    const { container } = render(<Chip tone="purple">conflict</Chip>);
    const el = container.firstChild as HTMLElement;
    expect(el.style.background).toBe('rgb(250, 245, 255)');
    expect(el.style.color).toBe('rgb(147, 51, 234)');
  });

  // Solid chips stay literal deliberately: a saturated fill with white text
  // reads correctly in both themes, and resolving the fill to a token would
  // LIGHTEN it in dark mode and drop white-on-colour below the contrast floor.
  test('solid variant uses saturated bg with white text', () => {
    const { container } = render(<Chip tone="caution" solid>×3</Chip>);
    const el = container.firstChild as HTMLElement;
    expect(el.style.background).toBe('rgb(234, 88, 12)');
    expect(el.style.color).toBe('rgb(255, 255, 255)');
  });

  test('mono adds monospace font', () => {
    const { container } = render(<Chip mono>×2</Chip>);
    const el = container.firstChild as HTMLElement;
    expect(el.style.fontFamily).toBe('monospace');
  });

  test('xs size has smaller padding/font', () => {
    const { container } = render(<Chip size="xs">x</Chip>);
    const el = container.firstChild as HTMLElement;
    expect(el.style.fontSize).toBe('10px');
  });

  test('forwards data-testid and aria-label', () => {
    render(<Chip data-testid="my-chip" aria-label="Status: Running">run</Chip>);
    expect(screen.getByTestId('my-chip')).toBeInTheDocument();
    expect(screen.getByLabelText('Status: Running')).toBeInTheDocument();
  });

  test('title attr forwarded', () => {
    render(<Chip title="3 attempts">×3</Chip>);
    expect(screen.getByTitle('3 attempts')).toBeInTheDocument();
  });

  test('style prop merges over defaults', () => {
    const { container } = render(<Chip style={{ marginLeft: 6 }}>x</Chip>);
    const el = container.firstChild as HTMLElement;
    expect(el.style.marginLeft).toBe('6px');
  });
});
