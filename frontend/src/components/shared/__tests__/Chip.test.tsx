import { describe, test, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import React from 'react';
import Chip from '../Chip';

describe('Chip', () => {
  test('renders children', () => {
    render(<Chip>Running</Chip>);
    expect(screen.getByText('Running')).toBeInTheDocument();
  });

  test('default tone is neutral soft', () => {
    const { container } = render(<Chip>x</Chip>);
    const el = container.firstChild as HTMLElement;
    expect(el.style.background).toBe('rgb(241, 245, 249)');
    expect(el.style.color).toBe('rgb(71, 85, 105)');
  });

  test('success tone', () => {
    const { container } = render(<Chip tone="success">ok</Chip>);
    const el = container.firstChild as HTMLElement;
    expect(el.style.background).toBe('rgb(240, 253, 244)');
    expect(el.style.color).toBe('rgb(22, 163, 74)');
  });

  test('danger tone', () => {
    const { container } = render(<Chip tone="danger">err</Chip>);
    const el = container.firstChild as HTMLElement;
    expect(el.style.background).toBe('rgb(254, 242, 242)');
    expect(el.style.color).toBe('rgb(220, 38, 38)');
  });

  test('info tone', () => {
    const { container } = render(<Chip tone="info">run</Chip>);
    const el = container.firstChild as HTMLElement;
    expect(el.style.background).toBe('rgb(239, 246, 255)');
  });

  test('warning tone', () => {
    const { container } = render(<Chip tone="warning">wait</Chip>);
    const el = container.firstChild as HTMLElement;
    expect(el.style.background).toBe('rgb(255, 251, 235)');
  });

  test('caution tone', () => {
    const { container } = render(<Chip tone="caution">timeout</Chip>);
    const el = container.firstChild as HTMLElement;
    expect(el.style.background).toBe('rgb(255, 247, 237)');
    expect(el.style.color).toBe('rgb(234, 88, 12)');
  });

  test('purple tone', () => {
    const { container } = render(<Chip tone="purple">conflict</Chip>);
    const el = container.firstChild as HTMLElement;
    expect(el.style.background).toBe('rgb(250, 245, 255)');
    expect(el.style.color).toBe('rgb(147, 51, 234)');
  });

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
