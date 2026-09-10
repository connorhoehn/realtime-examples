// The point of errorText is a judgement, not a transformation: an error we
// recognise gets upgraded to a sentence, and an error we do not recognise
// keeps its own words. Both halves are asserted here, because the failure
// mode of "friendlier error messages" is always the same one — a generic
// apology that leaves the reader with nothing.

import { describe, it, expect } from 'vitest';
import { explainError, explainErrorSummary } from '../errorText';
import { activityPhrase, activityFailureDetail } from '../activityText';

describe('explainError — recognised causes', () => {
  it('names the queue failure without naming the queue', () => {
    const raw =
      'enqueue failed: [durable-transport] publish to "transcription-job-queued" '
      + 'failed after 3 attempts: fetch failed';
    const { summary, detail } = explainError(raw);
    expect(summary).toContain('3 tries');
    expect(summary).not.toContain('transcription-job-queued');
    expect(summary).not.toContain('durable-transport');
    // The original is not destroyed — it moves behind a disclosure.
    expect(detail).toBe(raw);
  });

  it('turns a bare CLI stderr into an instruction', () => {
    const raw =
      'claude exited 1: Error: Input must be provided either through stdin or '
      + 'as a prompt argument when using --print';
    const { summary, detail } = explainError(raw);
    expect(summary).toContain('empty prompt');
    expect(summary).not.toContain('--print');
    expect(detail).toBe(raw);
  });

  it('explains a missing API key as configuration, not as a bug', () => {
    const raw =
      'It looks like you\'re running in a browser-like environment, which requires '
      + 'the "X-Api-Key" or "Authorization" headers to be explicitly omitted';
    expect(explainErrorSummary(raw)).toContain('Anthropic API key');
  });

  it('distinguishes a webhook that answered from one that did not', () => {
    expect(explainErrorSummary('webhook: HTTP 502 Bad Gateway')).toContain('502');
    expect(explainErrorSummary('webhook: fetch failed')).toContain("couldn't be reached");
  });

  it('keeps the CLI stderr when it is the whole answer', () => {
    expect(explainErrorSummary('claude exited 1: Not logged in')).toContain('Not logged in');
  });
});

describe('explainError — unrecognised causes', () => {
  it('does NOT replace an unknown error with an apology', () => {
    const raw = 'PipelineStep "score" produced 0 rows for input set B';
    const { summary, detail } = explainError(raw);
    expect(summary).toBe(raw);
    // Nothing was rewritten, so there is nothing to reveal — a caller can
    // skip the disclosure rather than offer an empty one.
    expect(detail).toBeNull();
  });

  it('strips machine framing but keeps the sentence', () => {
    const { summary } = explainError('[pipeline-engine] Error: Error: node "a" is unreachable');
    expect(summary).toBe('node "a" is unreachable');
  });

  it('takes the first line of a stack and keeps the rest for the disclosure', () => {
    const raw = 'boom\n    at foo (/x.ts:1:1)\n    at bar (/y.ts:2:2)';
    const { summary, detail } = explainError(raw);
    expect(summary).toBe('boom');
    expect(detail).toBe(raw);
  });

  it('only invents copy when there is genuinely nothing to report', () => {
    expect(explainError(null).summary).toBe('It failed, and no reason was reported.');
    expect(explainError('   ').detail).toBeNull();
  });
});

describe('activity rail', () => {
  const raw =
    'claude exited 1: Error: Input must be provided either through stdin or '
    + 'as a prompt argument when using --print';

  it('no longer prints CLI stderr at every user on every page', () => {
    const phrase = activityPhrase('pipeline.run.failed', { error: raw });
    expect(phrase).toContain('pipeline run failed');
    expect(phrase).not.toContain('--print');
    expect(phrase).toContain('empty prompt');
  });

  it('still hands the raw text to whoever wants it', () => {
    expect(activityFailureDetail('pipeline.run.failed', { error: raw })).toBe(raw);
    expect(activityFailureDetail('doc.comment', { text: 'hi' })).toBeNull();
  });

  it('says something rather than nothing when the event carried no reason', () => {
    expect(activityPhrase('pipeline.run.failed', {})).toContain('no reason was reported');
  });
});
