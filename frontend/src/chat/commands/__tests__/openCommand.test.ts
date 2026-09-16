import { describe, it, expect } from 'vitest';
import { openCommand } from '../openCommand';
import { commandArgumentFromMessageDocuments } from '../deps';
import { DOCS, makeCtx, makeDeps } from './fixtures';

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

  // Regression: an operator typed `/open`, picked "table test" from the
  // menu, and got "No document called "#table test"" — the CHANNEL's
  // display name, not the document they picked. The picked row's id never
  // made it into the run; the composer's own `#document` reference (a
  // second, independent way to name a document, meant for the message BODY)
  // fired instead, and its plain-text rendering — `#<title>` — is what
  // `resolveDocumentArgument` was left to search titles for.
  it('a picked suggestion opens THAT document by id — never a text search that could land on something named after the channel', async () => {
    // A stand-in for the channel's own display name showing up as a
    // document's title (the coincidence that made the bug look like a
    // channel-name leak): if this ever got matched by TEXT, the test would
    // pass for the wrong reason.
    const decoy = { id: 'd-decoy', title: '#table test', type: 'custom', status: 'active', createdBy: 'u', createdAt: 'x', updatedAt: 'x', icon: '📄' };
    const { deps } = makeDeps({ docsDomain: { documents: [decoy, ...DOCS], createDocument: () => {} } });
    const withDecoy = openCommand(deps);
    // The id a real pick carries ('d-road') resolves to Roadmap, not the
    // decoy — even though argumentText below is deliberately the decoy's
    // title, exactly what a stray `#table test` in the composer would leave
    // behind once the id is missing.
    const { ctx } = makeCtx('/open #table test', { argument: { id: 'd-road', label: 'Roadmap' }, argumentText: '#table test' });
    expect(await withDecoy.run(ctx)).toEqual({ kind: 'panel', panel: { kind: 'document', id: 'd-road', title: 'Roadmap' } });
  });

  it('an id that no longer resolves says so plainly, and does not fall back to guessing by title', async () => {
    const { ctx } = makeCtx('/open #table test', { argument: { id: 'not-a-real-id', label: 'Roadmap' }, argumentText: '#table test' });
    // Even though `argumentText` ("#table test") would not match anything
    // anyway, the message must be about the PICK ("Roadmap"), not the text.
    await expect(cmd.run(ctx)).rejects.toThrow('"Roadmap" is not here anymore — pick another from the open menu');
  });

  it('free text starting with "#" — the composer\'s own document-reference syntax, not this menu\'s — gets a message that says so', async () => {
    await expect(cmd.run(makeCtx('/open #table test').ctx)).rejects.toThrow('documents don\'t take a "#"');
  });
});

describe('commandArgumentFromMessageDocuments', () => {
  it('stands in for a missing pick when the whole argument is one #referenced document', () => {
    expect(commandArgumentFromMessageDocuments('#table test', [{ id: 'd-1', label: 'table test' }]))
      .toEqual({ id: 'd-1', label: 'table test' });
  });

  it('does not fire for more than one reference, none, or a reference plus other words', () => {
    expect(commandArgumentFromMessageDocuments('#table test', undefined)).toBeUndefined();
    expect(commandArgumentFromMessageDocuments('#table test', [])).toBeUndefined();
    expect(commandArgumentFromMessageDocuments('#table test', [{ id: 'd-1', label: 'table test' }, { id: 'd-2', label: 'Other' }])).toBeUndefined();
    expect(commandArgumentFromMessageDocuments('please open #table test now', [{ id: 'd-1', label: 'table test' }])).toBeUndefined();
  });
});
