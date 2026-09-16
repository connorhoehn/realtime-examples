import { describe, it, expect } from 'vitest';
import { newestOf, previewOf } from '../useChannelPreviews';

describe('channel previews', () => {
  it('reads the sender first, the way a DM row does, and says "You" for the reader', () => {
    const nameOf = (id: string) => ({ 'dev-carol': 'Carol Johnson' } as Record<string, string>)[id];
    expect(previewOf({ userId: 'dev-carol', message: 'see the  doc\n please', timestamp: 't' }, 'dev-eve', nameOf)).toBe('Carol Johnson: see the doc please');
    expect(previewOf({ userId: 'dev-eve', message: 'on it', timestamp: 't' }, 'dev-eve', nameOf)).toBe('You: on it');
    expect(previewOf({ userId: 'dev-bob', message: '', metadata: { attachments: [{}] }, timestamp: 't' }, 'dev-eve', nameOf)).toBe('dev-bob sent an attachment');
    expect(previewOf({ userId: 'dev-carol', message: 'x', metadata: { displayName: 'Carol' }, timestamp: 't' }, null, nameOf)).toBe('Carol: x');
  });
  it('picks the newest message whichever order the page arrives in', () => {
    expect(newestOf([{ message: 'a', timestamp: '2026-09-15T01:00:00Z' }, { message: 'b', timestamp: '2026-09-15T03:00:00Z' }, { message: 'c', timestamp: '2026-09-15T02:00:00Z' }])?.message).toBe('b');
    expect(newestOf([])).toBeNull();
  });
});
