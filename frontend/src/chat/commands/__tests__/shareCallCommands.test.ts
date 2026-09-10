import { describe, it, expect } from 'vitest';
import { isChatCommandInScope } from '@connorhoehn/ui-components/social';
import { shareCommand } from '../shareCommand';
import { callCommand } from '../callCommand';
import { makeCtx, makeDeps } from './fixtures';

describe('/share', () => {
  it('posts the picked document through the page\'s own share path', async () => {
    const stubs = makeDeps();
    const cmd = shareCommand(stubs.deps);
    expect(cmd.argument!.onPick!({ id: 'd-road', label: 'Roadmap' })).toBe('execute');
    expect(await cmd.run(makeCtx('/share Roadmap', { argument: { id: 'd-road', label: 'Roadmap' } }).ctx)).toEqual({ kind: 'none' });
    expect(stubs.shareDocument).toHaveBeenCalledWith('d-road');
    await cmd.run(makeCtx('/share retro').ctx);
    expect(stubs.shareDocument).toHaveBeenLastCalledWith('d-old');
  });

  it('is out of scope where the page cannot share', () => {
    const cmd = shareCommand(makeDeps({ shareDocument: undefined }).deps);
    expect(isChatCommandInScope(cmd, makeCtx('/share x').ctx)).toBe(false);
    expect(isChatCommandInScope(shareCommand(makeDeps().deps), makeCtx('/share x').ctx)).toBe(true);
  });
});

describe('/call', () => {
  it('starts an audio call by default and a video call when asked', async () => {
    const stubs = makeDeps();
    const cmd = callCommand(stubs.deps);
    expect(await cmd.run(makeCtx('/call').ctx)).toEqual({ kind: 'none' });
    expect(stubs.startCall).toHaveBeenLastCalledWith(true);
    await cmd.run(makeCtx('/call video').ctx);
    expect(stubs.startCall).toHaveBeenLastCalledWith(false);
  });

  it('is in scope in rooms and DMs alike, and only while the page can call', () => {
    let can = true;
    const cmd = callCommand(makeDeps({ canCall: () => can }).deps);
    expect(isChatCommandInScope(cmd, makeCtx('/call').ctx)).toBe(true);
    expect(isChatCommandInScope(cmd, makeCtx('/call', { channel: 'chat:dm:a:b', channelKind: undefined }).ctx)).toBe(true);
    can = false;
    expect(isChatCommandInScope(cmd, makeCtx('/call').ctx)).toBe(false);
    expect(isChatCommandInScope(callCommand(makeDeps({ startCall: undefined }).deps), makeCtx('/call').ctx)).toBe(false);
  });
});
