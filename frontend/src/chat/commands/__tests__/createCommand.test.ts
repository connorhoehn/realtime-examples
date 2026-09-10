import { describe, it, expect } from 'vitest';
import { createCommand } from '../createCommand';
import { makeCtx, makeDeps } from './fixtures';

describe('/create', () => {
  it('offers the types plus a Blank page, and a pick is inserted so the title can follow', async () => {
    const cmd = createCommand(makeDeps().deps);
    const rows = await cmd.argument!.search('');
    expect(rows.map((r) => r.label)).toEqual(['Blank page', 'Spec', 'Decision record']);
    expect((await cmd.argument!.search('dec')).map((r) => r.label)).toEqual(['Decision record']);
    expect(cmd.argument!.onPick).toBeUndefined();
  });

  it('creates a typed page bound to the channel with the rest of the text as its title, and opens it', async () => {
    const stubs = makeDeps();
    const cmd = createCommand(stubs.deps);
    const { ctx, opened, toasts } = makeCtx('/create Spec Payments v2', { argument: { id: 't-spec', label: 'Spec' } });
    expect(await cmd.run(ctx)).toEqual({ kind: 'none' });
    expect(stubs.created[0]).toMatchObject({ title: 'Payments v2', type: 'Spec', icon: '📐', documentTypeId: 't-spec', shape: 'page', channel: 'room:design' });
    expect(opened).toEqual([{ kind: 'document', id: 'new-1', title: 'Payments v2' }]);
    expect(toasts[0]).toMatch(/Creating “Payments v2” as Spec/);
  });

  it('reads the type from the text when nothing was picked — longest name first — and Blank page means untyped', async () => {
    const stubs = makeDeps();
    const cmd = createCommand(stubs.deps);
    await cmd.run(makeCtx('/create Decision record Use Redis').ctx);
    expect(stubs.created[0]).toMatchObject({ title: 'Use Redis', type: 'Decision record', documentTypeId: 't-adr' });
    await cmd.run(makeCtx('/create Blank page Scratch').ctx);
    expect(stubs.created[1]).toMatchObject({ title: 'Scratch', type: 'custom' });
    expect(stubs.created[1]!.documentTypeId).toBeUndefined();
    await cmd.run(makeCtx('/create Just a title').ctx);
    expect(stubs.created[2]).toMatchObject({ title: 'Just a title', type: 'custom' });
  });

  it('defaults the title and refuses without documents', async () => {
    const stubs = makeDeps();
    await createCommand(stubs.deps).run(makeCtx('/create', { argument: { id: 'blank', label: 'Blank page' } }).ctx);
    expect(stubs.created[0]).toMatchObject({ title: 'Untitled', type: 'custom' });
    await expect(createCommand(makeDeps({ docsDomain: null }).deps).run(makeCtx('/create x').ctx)).rejects.toThrow(/not available/);
  });
});
