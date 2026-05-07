// frontend/src/api/__tests__/pipelineBreakpointPatch.test.ts
//
// Tests for the hub#2226 paused-context patch API client.
//   - 200 → resolves PatchResult
//   - 422 → throws PatchValidationRejectedError carrying reason
//   - other non-2xx → throws PatchHttpError
//   - DELETE 204 → resolves
//   - DELETE other → throws PatchHttpError

import { describe, test, expect, beforeEach, vi, afterEach } from 'vitest';
import {
  applyPatch,
  revertPatch,
  PatchValidationRejectedError,
  PatchHttpError,
} from '../pipelineBreakpointPatch';

const origFetch = globalThis.fetch;

function mockFetch(impl: (...args: Parameters<typeof fetch>) => Promise<Response>) {
  globalThis.fetch = vi.fn(impl) as unknown as typeof fetch;
}

afterEach(() => {
  globalThis.fetch = origFetch;
});

describe('applyPatch', () => {
  test('200 resolves with the executor PatchResult', async () => {
    const result = {
      patchId: 'p-1',
      before: { foo: 'bar' },
      after: { foo: 'baz' },
      validation: { ok: true },
    };
    mockFetch(async () =>
      new Response(JSON.stringify(result), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const res = await applyPatch('pipe', 'run', 'step', {
      mode: 'merge',
      values: { foo: 'baz' },
    });
    expect(res).toEqual(result);
  });

  test('422 throws PatchValidationRejectedError with reason from result.validation', async () => {
    mockFetch(async () =>
      new Response(
        JSON.stringify({
          error: 'patch rejected by validator',
          result: {
            patchId: 'p-2',
            before: { x: 1 },
            after: { x: 1 },
            validation: { ok: false, reason: 'x must remain 1' },
          },
        }),
        { status: 422 },
      ),
    );

    await expect(
      applyPatch('pipe', 'run', 'step', { mode: 'merge', values: { x: 2 } }),
    ).rejects.toBeInstanceOf(PatchValidationRejectedError);

    try {
      await applyPatch('pipe', 'run', 'step', { mode: 'merge', values: { x: 2 } });
    } catch (err) {
      expect(err).toBeInstanceOf(PatchValidationRejectedError);
      expect((err as PatchValidationRejectedError).reason).toBe('x must remain 1');
      expect((err as PatchValidationRejectedError).result).toBeDefined();
    }
  });

  test('422 falls back to top-level error string when result is absent', async () => {
    mockFetch(async () =>
      new Response(JSON.stringify({ error: 'top-level reason' }), { status: 422 }),
    );
    try {
      await applyPatch('pipe', 'run', 'step', { mode: 'merge', values: {} });
      throw new Error('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(PatchValidationRejectedError);
      expect((err as PatchValidationRejectedError).reason).toBe('top-level reason');
    }
  });

  test('409 throws PatchHttpError with status', async () => {
    mockFetch(async () =>
      new Response(JSON.stringify({ error: 'not paused' }), { status: 409 }),
    );
    try {
      await applyPatch('pipe', 'run', 'step', { mode: 'merge', values: {} });
      throw new Error('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(PatchHttpError);
      expect((err as PatchHttpError).status).toBe(409);
    }
  });

  test('503 throws PatchHttpError', async () => {
    mockFetch(async () => new Response('bridge unavailable', { status: 503 }));
    await expect(
      applyPatch('pipe', 'run', 'step', { mode: 'merge', values: {} }),
    ).rejects.toBeInstanceOf(PatchHttpError);
  });

  test('hits the right URL with appliedBy in the body', async () => {
    let captured: { url?: string; body?: string } = {};
    mockFetch(async (url, init) => {
      captured = {
        url: typeof url === 'string' ? url : url instanceof URL ? url.href : url.toString(),
        body: typeof init?.body === 'string' ? init.body : undefined,
      };
      return new Response(
        JSON.stringify({
          patchId: 'p-3',
          before: {},
          after: {},
          validation: { ok: true },
        }),
        { status: 200 },
      );
    });

    await applyPatch('pipe-A', 'run-B', 'step C', { mode: 'merge', values: { a: 1 } }, 'alice');
    expect(captured.url).toContain('/api/pipelines/pipe-A/runs/run-B/breakpoint/step%20C/patch');
    const parsed = JSON.parse(captured.body ?? '{}');
    expect(parsed.appliedBy).toBe('alice');
    expect(parsed.patch).toEqual({ mode: 'merge', values: { a: 1 } });
  });
});

describe('revertPatch', () => {
  test('204 resolves cleanly', async () => {
    mockFetch(async () => new Response(null, { status: 204 }));
    await expect(revertPatch('p', 'r', 's', 'patch-1')).resolves.toBeUndefined();
  });

  test('409 throws PatchHttpError', async () => {
    mockFetch(async () =>
      new Response(JSON.stringify({ error: 'no longer paused' }), { status: 409 }),
    );
    try {
      await revertPatch('p', 'r', 's', 'patch-1');
      throw new Error('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(PatchHttpError);
      expect((err as PatchHttpError).status).toBe(409);
    }
  });
});
