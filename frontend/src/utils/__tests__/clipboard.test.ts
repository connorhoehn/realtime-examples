// Copying text, and knowing whether it worked.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { copyText, COPY_FAILED_MESSAGE } from '../clipboard';

const setClipboard = (value: unknown) => {
  Object.defineProperty(globalThis, 'navigator', {
    value: value === undefined ? {} : { clipboard: value },
    configurable: true,
    writable: true,
  });
};

afterEach(() => { vi.restoreAllMocks(); });

describe('copyText', () => {
  it('reports success when the write resolves', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    setClipboard({ writeText });
    await expect(copyText('hello')).resolves.toEqual({ ok: true });
    expect(writeText).toHaveBeenCalledWith('hello');
  });

  it('reports failure when there is no clipboard API at all', async () => {
    // Any page not on https or localhost, and jsdom. The old code's `?.`
    // swallowed this and the caller said "copied" anyway.
    setClipboard(undefined);
    await expect(copyText('hello')).resolves.toEqual({ ok: false, reason: 'unavailable' });
  });

  it('reports failure when the browser refuses', async () => {
    setClipboard({ writeText: vi.fn().mockRejectedValue(new Error('NotAllowedError')) });
    await expect(copyText('hello')).resolves.toEqual({ ok: false, reason: 'refused' });
  });

  it('never throws, so a caller cannot forget to catch it', async () => {
    setClipboard({ writeText: vi.fn(() => { throw new Error('sync boom'); }) });
    await expect(copyText('hello')).resolves.toMatchObject({ ok: false });
  });

  it('offers one sentence for both failures — they are not worth telling apart', () => {
    expect(COPY_FAILED_MESSAGE).toMatch(/clipboard access/i);
  });
});
