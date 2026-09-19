import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ErrorBoundary } from '../ErrorBoundary';

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function Broken({ message }: { message: string }): never { throw new Error(message); }

describe('page load recovery', () => {
  it('reloads the document instead of retrying a cached rejected import', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const reload = vi.fn();
    vi.stubGlobal('location', { reload });
    render(<ErrorBoundary name="types"><Broken message="Failed to fetch dynamically imported module: /old-chunk.js" /></ErrorBoundary>);
    fireEvent.click(screen.getByRole('button', { name: 'Reload page' }));
    expect(reload).toHaveBeenCalledOnce();
    expect(screen.queryByText(/old-chunk/)).toBeNull();
  });

  it('keeps ordinary render failures on the normal retry path', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    render(<ErrorBoundary name="types"><Broken message="Cannot render this view" /></ErrorBoundary>);
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(screen.getByText('Cannot render this view')).toBeTruthy();
  });
});


it('offers a full reload for a disconnected React hook dispatcher', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const reload = vi.fn();
  vi.stubGlobal('location', { reload });
  render(<ErrorBoundary name="documents"><Broken message="Cannot read properties of null (reading 'useState')" /></ErrorBoundary>);
  fireEvent.click(screen.getByRole('button', { name: 'Reload page' }));
  expect(reload).toHaveBeenCalledOnce();
});
