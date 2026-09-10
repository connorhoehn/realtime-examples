import { describe, it, expect, afterEach, vi } from 'vitest';
import { isChatCommandInScope } from '@connorhoehn/ui-components/social';
import { transformCommand } from '../transformCommand';
import { makeCtx, makeDeps, stubDispatch } from './fixtures';

afterEach(() => vi.restoreAllMocks());

const openRoadmap = { current: { kind: 'document', id: 'd-road' } as const, open: () => {}, close: () => {} };

describe('/transform', () => {
  it('needs an open document and offers the types without a Blank row', async () => {
    const cmd = transformCommand(makeDeps().deps);
    expect(isChatCommandInScope(cmd, makeCtx('/transform').ctx)).toBe(false);
    expect(isChatCommandInScope(cmd, makeCtx('/transform', { sidePanel: openRoadmap }).ctx)).toBe(true);
    expect((await cmd.argument!.search('')).map((r) => r.label)).toEqual(['Spec', 'Decision record']);
    expect(cmd.argument!.onPick!({ id: 't-adr', label: 'Decision record' })).toBe('execute');
  });

  it('creates the empty typed page, dispatches with the source in extra, and opens the new page', async () => {
    const stubs = makeDeps();
    const dispatch = stubDispatch();
    const cmd = transformCommand(stubs.deps);
    const { ctx, opened } = makeCtx('/transform Decision record', { argument: { id: 't-adr', label: 'Decision record' }, sidePanel: { ...openRoadmap, open: (p) => { opened.push(p); } } });
    const outcome = await cmd.run(ctx);

    // Bodyless: the run is about to write it; no type kick-start.
    expect(stubs.created[0]).toMatchObject({ title: 'Roadmap — Decision record', type: 'Decision record', icon: '⚖️', documentTypeId: 't-adr', shape: 'page', bodyless: true, channel: 'room:design' });
    const req = dispatch.request();
    expect(req.url).toBe('http://api.test/api/chat/commands/transform/run');
    expect(req.body).toEqual({
      channel: 'room:design',
      text: '/transform Decision record',
      argumentText: 'Decision record',
      argument: { id: 't-adr', label: 'Decision record' },
      documentId: 'new-1',
      requestedByName: 'Ada', clientPostsCard: true,
      extra: { sourceDocumentId: 'd-road' },
    });
    expect(outcome).toMatchObject({ kind: 'run', pipelineId: 'transform-pipeline', echo: '/transform Decision record' });
    // The card names the NEW page (the wire body above carries only its id).
    expect((outcome as { card: Record<string, unknown> }).card).toMatchObject({ documentId: 'new-1', documentTitle: 'Roadmap — Decision record' });
    expect(opened).toEqual([{ kind: 'document', id: 'new-1', title: 'Roadmap — Decision record' }]);
  });

  it('resolves the type from the text, and refuses an unknown one', async () => {
    const stubs = makeDeps();
    stubDispatch();
    const cmd = transformCommand(stubs.deps);
    await cmd.run(makeCtx('/transform spec', { sidePanel: openRoadmap }).ctx);
    expect(stubs.created[0]).toMatchObject({ documentTypeId: 't-spec' });
    await expect(cmd.run(makeCtx('/transform haiku', { sidePanel: openRoadmap }).ctx)).rejects.toThrow('No document type called "haiku"');
    await expect(cmd.run(makeCtx('/transform', { sidePanel: openRoadmap }).ctx)).rejects.toThrow(/pick the type/i);
  });

  it('fails, rather than wedging, when the gateway never reports the new page', async () => {
    const stubs = makeDeps({}, { createResponds: false });
    const fetchMock = stubDispatch().fetchMock;
    await expect(transformCommand(stubs.deps).run(makeCtx('/transform Spec', { sidePanel: openRoadmap }).ctx)).rejects.toThrow(/not created in time/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
