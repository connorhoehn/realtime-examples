/**
 * `/agent`'s grammar.
 *
 * This is a deliberate MIRROR of platform-api's `parseAgentLoopCommand`, and
 * the server re-parses and wins — so the thing worth asserting is not that the
 * client is right on its own, but that it agrees with the server on the cases
 * where a disagreement would be invisible: a slash mid-sentence, a budget and
 * a model typed in either order, a clamp at each end.
 */
import { describe, expect, it } from 'vitest';
import { budgetLabel, parseAgentCommand } from '../agentCommand';

describe('parseAgentCommand', () => {
  it('reads the example from the brief', () => {
    const parsed = parseAgentCommand('/meeting /agenda create a meeting with the platform team and create a ppt based on that meeting and the active board work 200k');
    expect(parsed.hints).toEqual(['meeting', 'agenda']);
    expect(parsed.contextBudgetTokens).toBe(200_000);
    expect(parsed.model).toBe('sonnet');
    expect(parsed.instruction).toBe('create a meeting with the platform team and create a ppt based on that meeting and the active board work');
  });

  it('defaults a bare instruction to sonnet on 200k', () => {
    expect(parseAgentCommand('tidy the release notes')).toEqual({
      instruction: 'tidy the release notes',
      hints: [],
      contextBudgetTokens: 200_000,
      model: 'sonnet',
    });
  });

  it('takes hints only from the LEADING tokens — a slash inside the sentence is words', () => {
    const parsed = parseAgentCommand('/research compare either/or with https://example.com/docs');
    expect(parsed.hints).toEqual(['research']);
    expect(parsed.instruction).toBe('compare either/or with https://example.com/docs');
  });

  it('accepts the trailing model and budget in either order, and in either spelling', () => {
    expect(parseAgentCommand('write the deck --model opus 500k')).toMatchObject({ model: 'opus', contextBudgetTokens: 500_000, instruction: 'write the deck' });
    expect(parseAgentCommand('write the deck 500k --model opus')).toMatchObject({ model: 'opus', contextBudgetTokens: 500_000, instruction: 'write the deck' });
    expect(parseAgentCommand('write the deck --model=haiku 50k')).toMatchObject({ model: 'haiku', contextBudgetTokens: 50_000, instruction: 'write the deck' });
  });

  it('clamps a budget at both ends rather than believing it', () => {
    expect(parseAgentCommand('go 1k').contextBudgetTokens).toBe(20_000);
    expect(parseAgentCommand('go 9000k').contextBudgetTokens).toBe(1_000_000);
  });

  it('stops at six hints, leaving the rest as words', () => {
    const parsed = parseAgentCommand('/a /b /c /d /e /f /g do it');
    expect(parsed.hints).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
    expect(parsed.instruction).toBe('/g do it');
  });

  it('leaves an empty instruction empty, so the command can refuse', () => {
    expect(parseAgentCommand('   ').instruction).toBe('');
    expect(parseAgentCommand('/meeting 200k').instruction).toBe('');
  });

  it('formats a budget the way the composer hint says it', () => {
    expect(budgetLabel(200_000)).toBe('200k');
    expect(budgetLabel(20_000)).toBe('20k');
    expect(budgetLabel(500)).toBe('500');
  });
});
