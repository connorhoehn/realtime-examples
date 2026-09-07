/**
 * @vitest-environment jsdom
 */
// A page-shaped document keeps its content in ONE fragment, not in `sections`
// — so an export built from `data.sections` wrote a file with a title and
// nothing under it. Silently: you get a download, it opens, and your document
// is not in it.

import { describe, expect, it } from 'vitest';
import { canvasFragmentToMarkdown } from '../useDocumentActions';

const frag = (xml: string) => ({ toString: () => xml });

describe('canvasFragmentToMarkdown', () => {
  it('is empty for an empty body rather than inventing one', () => {
    expect(canvasFragmentToMarkdown(frag(''))).toBe('');
    expect(canvasFragmentToMarkdown(null)).toBe('');
  });

  it('keeps heading levels', () => {
    const md = canvasFragmentToMarkdown(frag('<heading level="2">Background</heading>'));
    expect(md).toBe('## Background');
  });

  it('writes paragraphs as prose', () => {
    expect(canvasFragmentToMarkdown(frag('<paragraph>Hello there</paragraph>')))
      .toBe('Hello there');
  });

  it('writes a bullet list as a list, not as loose lines', () => {
    const md = canvasFragmentToMarkdown(frag(
      '<bulletList><listItem><paragraph>one</paragraph></listItem><listItem><paragraph>two</paragraph></listItem></bulletList>',
    ));
    expect(md).toBe('- one\n- two');
  });

  it('numbers an ordered list', () => {
    const md = canvasFragmentToMarkdown(frag(
      '<orderedList><listItem><paragraph>first</paragraph></listItem><listItem><paragraph>second</paragraph></listItem></orderedList>',
    ));
    expect(md).toBe('1. first\n2. second');
  });

  it('carries a task list’s checked state', () => {
    const md = canvasFragmentToMarkdown(frag(
      '<taskList><taskItem checked="true"><paragraph>done</paragraph></taskItem><taskItem checked="false"><paragraph>todo</paragraph></taskItem></taskList>',
    ));
    expect(md).toBe('- [x] done\n- [ ] todo');
  });

  it('fences a code block', () => {
    expect(canvasFragmentToMarkdown(frag('<codeBlock>const a = 1;</codeBlock>')))
      .toBe('```\nconst a = 1;\n```');
  });

  // A diagram is a picture; markdown has nowhere to put it, and dropping it
  // silently would misrepresent how much document there is.
  it('leaves a mark where a diagram was', () => {
    expect(canvasFragmentToMarkdown(frag('<macro data-macro="diagram">id: 7</macro>')))
      .toBe('_[diagram]_');
  });

  it('keeps blocks in document order', () => {
    const md = canvasFragmentToMarkdown(frag(
      '<heading level="1">Title</heading><paragraph>Body</paragraph><horizontalRule></horizontalRule>',
    ));
    expect(md).toBe('# Title\n\nBody\n\n---');
  });
});
