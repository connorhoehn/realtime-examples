// The "Workflow ▾" picker writes the /workflow command as a line of its own,
// so the composer can hide the whole line behind its chip and the caret lands
// on the instruction line.
import { describe, expect, it } from 'vitest';
import { withWorkflowLine } from '../workflowCommand';

describe('withWorkflowLine', () => {
  it('an empty draft gets the command line plus an empty instruction line', () => {
    expect(withWorkflowLine('', { label: 'presentation-deck' })).toBe('<p>/workflow presentation-deck</p><p></p>');
    expect(withWorkflowLine('<p></p>', { label: 'presentation-deck' })).toBe('<p>/workflow presentation-deck</p><p></p>');
  });
  it('keeps the instruction, replacing an earlier command line', () => {
    expect(withWorkflowLine('<p>/workflow old</p><p>Make a deck</p>', { label: 'new' })).toBe('<p>/workflow new</p><p>Make a deck</p>');
    expect(withWorkflowLine('<p>Make a deck</p>', { label: 'a&b' })).toBe('<p>/workflow a&amp;b</p><p>Make a deck</p>');
  });
});
