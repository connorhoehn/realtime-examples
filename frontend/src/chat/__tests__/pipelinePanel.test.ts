// Tests for addressing a pipeline as a side panel.

import { describe, it, expect } from 'vitest';
import {
  pipelinePagePath,
  pipelinePanelRef,
  parsePipelinePanelId,
  pipelinePanelHref,
} from '../pipelinePanel';
import { sidePanelFromSearch } from '@connorhoehn/ui-components/social';

describe('pipelinePanelRef / parsePipelinePanelId', () => {
  it('round-trips a plain id', () => {
    expect(parsePipelinePanelId(pipelinePanelRef('call-transcription'))).toBe(
      'call-transcription',
    );
  });

  it('round-trips an id containing colons', () => {
    // platform-api mints these: `doc-auto:<hash>:<hash>`.
    const id = 'doc-auto:54dfc96d:73770dc2';
    expect(parsePipelinePanelId(pipelinePanelRef(id))).toBe(id);
  });

  it('declines a panel of another kind', () => {
    expect(parsePipelinePanelId({ kind: 'run', id: 'a:b' })).toBeNull();
  });

  it('declines an empty id', () => {
    expect(parsePipelinePanelId({ kind: 'pipeline', id: '' })).toBeNull();
  });
});

describe('pipelinePagePath', () => {
  it('encodes the id', () => {
    expect(pipelinePagePath('doc auto:1')).toBe('/pipelines/doc%20auto%3A1');
  });
});

describe('pipelinePanelHref', () => {
  it('falls back to the chat page when no conversation is known', () => {
    expect(pipelinePanelHref('call-transcription')).toBe(
      '/social/chat?panel=pipeline:call-transcription',
    );
  });

  it('opens inside a conversation when one is given', () => {
    const href = pipelinePanelHref('call-transcription', {
      channel: 'general',
      conversationPath: (c) => `/social/chat/${c}`,
    });
    expect(href).toBe('/social/chat/general?panel=pipeline:call-transcription');
  });
});

// The library parser is what MessagesPage uses. These pin the behaviour this
// panel kind depends on — that an app-defined kind survives the URL, and that
// an id keeps every colon after the first.
describe('sidePanelFromSearch, for an app-defined kind', () => {
  const parse = (q: string) => sidePanelFromSearch(new URLSearchParams(q));

  it('resolves this app’s own panel kinds', () => {
    expect(parse('panel=pipeline:call-transcription')).toEqual({
      kind: 'pipeline',
      id: 'call-transcription',
    });
  });

  it('keeps everything after the first colon as the id', () => {
    expect(parse('panel=pipeline:doc-auto:54dfc96d:73770dc2')).toEqual({
      kind: 'pipeline',
      id: 'doc-auto:54dfc96d:73770dc2',
    });
  });

  it('still resolves the kinds the library knows', () => {
    expect(parse('panel=document:abc')).toEqual(
      expect.objectContaining({ kind: 'document', id: 'abc' }),
    );
  });

  it('returns null when there is no panel at all', () => {
    expect(parse('as=eve')).toBeNull();
  });
});
