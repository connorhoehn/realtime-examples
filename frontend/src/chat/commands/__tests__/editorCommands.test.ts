// The editor's command layer: one list for the conversation panel and the
// page's docked composer, and only what those send paths can route.
import { describe, it, expect } from 'vitest';
import { isChatCommandInScope } from '@connorhoehn/ui-components/social';
import { editorDocumentCommands } from '../editorCommands';
import { makeCtx } from './fixtures';

describe('editorDocumentCommands', () => {
  const commands = editorDocumentCommands('http://api');

  it('is /doc alone, relabelled for the page it sits inside, with the editor reason when out of scope', () => {
    expect(commands.map((c) => c.trigger)).toEqual(['/doc']);
    expect(commands[0]).toMatchObject({ label: 'Edit this document with Haiku', disabledHint: 'This conversation is not attached to a document' });
  });

  it('is in scope only while a document is the open one', () => {
    expect(isChatCommandInScope(commands[0]!, makeCtx('/doc x').ctx)).toBe(false);
    const open = makeCtx('/doc x', { sidePanel: { current: { kind: 'document', id: 'd1' }, open: () => {}, close: () => {} } }).ctx;
    expect(isChatCommandInScope(commands[0]!, open)).toBe(true);
  });
});
