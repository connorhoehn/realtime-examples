import { describe, test, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import Banner from '../Banner';

describe('Banner', () => {
  test('renders children', () => {
    render(<Banner>Something went wrong</Banner>);
    expect(screen.getByText('Something went wrong')).toBeInTheDocument();
  });

  test('renders title as bold prefix', () => {
    render(<Banner title="Error:">Details here</Banner>);
    expect(screen.getByText('Error:')).toBeInTheDocument();
    expect(screen.getByText('Details here')).toBeInTheDocument();
  });

  test('shows dismiss button when onDismiss provided', () => {
    const onDismiss = vi.fn();
    render(<Banner onDismiss={onDismiss}>msg</Banner>);
    const btn = screen.getByRole('button', { name: /dismiss/i });
    fireEvent.click(btn);
    expect(onDismiss).toHaveBeenCalledOnce();
  });

  test('hides dismiss button when onDismiss not provided', () => {
    render(<Banner>msg</Banner>);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  test('error variant uses red palette', () => {
    const { container } = render(<Banner variant="error">err</Banner>);
    const div = container.firstChild as HTMLElement;
    expect(div.style.background).toBe('rgb(254, 242, 242)');
  });

  test('warning variant uses amber palette', () => {
    const { container } = render(<Banner variant="warning">warn</Banner>);
    const div = container.firstChild as HTMLElement;
    expect(div.style.background).toBe('rgb(255, 251, 235)');
  });

  test('info variant uses blue palette', () => {
    const { container } = render(<Banner variant="info">info</Banner>);
    const div = container.firstChild as HTMLElement;
    expect(div.style.background).toBe('rgb(239, 246, 255)');
  });

  test('success variant uses green palette', () => {
    const { container } = render(<Banner variant="success">ok</Banner>);
    const div = container.firstChild as HTMLElement;
    expect(div.style.background).toBe('rgb(240, 253, 244)');
  });

  test('has role=alert for screen readers', () => {
    render(<Banner>msg</Banner>);
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });
});
