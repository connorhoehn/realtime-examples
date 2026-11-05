// frontend/src/components/__tests__/ActivityPanel.wiring.test.tsx
//
// The local ActivityPanel copy is gone; PanelsView renders the library's
// (ui-components 2.354.x). What is app-specific, and what this file now
// guards, is the `baseUrl` this app hands it.
//
// That prop is the whole reason a copy existed: the library resolves
// `import.meta.env.VITE_PLATFORM_API_URL` at ITS OWN build time, so the
// published bundle carries `''` and hydration silently no-ops — an empty
// feed, no error, nothing to notice. Passing the app's resolved origin is
// what makes a real request happen, and only then can a failed one be
// reported.
//
// So the original assertion is kept verbatim: a failing `/api/activity`
// must surface an inline error + retry, never the bare "No activity yet"
// empty state. Regression cover for hub task #2.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

// No `vi.stubEnv` here on purpose. The library bundle's own
// `import.meta.env` was frozen at ITS build time, so stubbing this app's
// would prove nothing — `baseUrl` below is the only thing that reaches it,
// which is exactly the wiring under test.

import { ActivityPanel } from '@connorhoehn/ui-components/social';
import { ToastProvider } from '@connorhoehn/ui-components/shared';

// Cognito-style JWT with a `sub` claim. Valid base64 in the payload segment.
const ID_TOKEN = `header.${btoa(JSON.stringify({ sub: 'user-123' }))}.sig`;

function renderPanel() {
  return render(
    <ToastProvider>
      <ActivityPanel
        idToken={ID_TOKEN}
        sendMessage={() => {}}
        onMessage={() => () => {}}
        connectionState="disconnected"
        baseUrl="http://api.test"
      />
    </ToastProvider>,
  );
}

describe('ActivityPanel wiring — fetch error surfacing', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('renders an inline error + retry button when /api/activity fails', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response('boom', { status: 500, statusText: 'Internal Server Error' }),
    );
    vi.stubGlobal('fetch', fetchMock);

    renderPanel();

    // Panel message ("Couldn't load activity") is distinct from the toast
    // copy ("Couldn't load activity feed") so an exact-string match scopes
    // to the inline error.
    expect(await screen.findByText("Couldn't load activity")).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /retry/i })).toBeInTheDocument();
    // The bare "No activity yet" empty state must NOT show when the fetch failed.
    expect(screen.queryByText(/no activity yet/i)).not.toBeInTheDocument();
  });

  it('refetches when retry is clicked, and clears the error on success', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('boom', { status: 500 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ items: [], nextKey: null }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    vi.stubGlobal('fetch', fetchMock);

    renderPanel();

    const retry = await screen.findByRole('button', { name: /retry/i });
    await act(async () => {
      fireEvent.click(retry);
    });

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(await screen.findByText(/no activity yet/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /retry/i })).not.toBeInTheDocument();
  });
});
