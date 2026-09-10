import { describe, it, expect } from 'vitest';
import { openCommand } from '../openCommand';
import { makeCtx, makeDeps } from './fixtures';

describe('/open', () => {
  const cmd = openCommand(makeDeps().deps);

  it('searches documents by title, most recent first, and a pick executes', async () => {
    const all = await cmd.argument!.search('');
    expect(all.map((r) => r.id)).toEqual(['d-road', 'd-plan', 'd-old']);
    const road = await cmd.argument!.search('road');
    expect(road.map((r) => r.label)).toEqual(['Roadmap', 'Roadmap review plan']);
    expect(road[0]!.hint).toContain('Spec');
    expect(cmd.argument!.onPick!(road[0]!)).toBe('execute');
  });

  it('caps the menu at eight rows', async () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ id: `d${i}`, title: `Doc ${i}`, type: 'custom', status: 'active', createdBy: 'u', createdAt: 'x', updatedAt: `2026-09-${String(i + 1).padStart(2, '0')}T00:00:00Z`, icon: '📄' }));
    const wide = openCommand(makeDeps({ docsDomain: { documents: many, createDocument: () => {} } }).deps);
    expect((await wide.argument!.search('')).length).toBe(8);
  });

  it('opens the picked document as the side panel', async () => {
    const { ctx } = makeCtx('/open Roadmap', { argument: { id: 'd-road', label: 'Roadmap' } });
    expect(await cmd.run(ctx)).toEqual({ kind: 'panel', panel: { kind: 'document', id: 'd-road', title: 'Roadmap' } });
  });

  it('falls back to the typed title — exact match before substring', async () => {
    expect(await cmd.run(makeCtx('/open roadmap').ctx)).toMatchObject({ panel: { id: 'd-road' } });
    expect(await cmd.run(makeCtx('/open review').ctx)).toMatchObject({ panel: { id: 'd-plan' } });
  });

  it('says so when nothing matches, or nothing was named', async () => {
    await expect(cmd.run(makeCtx('/open nonesuch').ctx)).rejects.toThrow('No document called "nonesuch"');
    await expect(cmd.run(makeCtx('/open').ctx)).rejects.toThrow(/which document to open/);
  });
});
