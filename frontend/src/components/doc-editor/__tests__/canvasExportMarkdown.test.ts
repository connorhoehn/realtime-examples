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

  // -------------------------------------------------------------------------
  // The two block kinds that used to leave through the `default` branch.
  //
  // Both are in the canvas schema — `AuthedImage` and `TableKit` are in
  // CANVAS_EXTENSIONS — and neither had a case here, so both were handled by
  // `textOf`. An image has no text content, so it returned `[]` and the figure
  // was GONE; a table has nothing but text content, so every cell in it was
  // concatenated into one run-together line. Neither failed, and both are on
  // the path that print falls back to when no editor is mounted.
  // -------------------------------------------------------------------------

  describe('an image', () => {
    it('is exported as a picture, not dropped for having no text', () => {
      const md = canvasFragmentToMarkdown(
        frag('<image src="/api/uploads/abc.png" alt="The seam"></image>'),
      );
      expect(md).toBe('![The seam](/api/uploads/abc.png)');
    });

    it('survives with no alt text', () => {
      expect(canvasFragmentToMarkdown(frag('<image src="/api/uploads/abc.png"></image>')))
        .toBe('![](/api/uploads/abc.png)');
    });

    // The src is stored in the document and the credential belongs to the
    // reader. Baking a token into a file somebody mails around would leak it.
    it('writes the stored src, with no credential in it', () => {
      const md = canvasFragmentToMarkdown(frag('<image src="/api/uploads/abc.png"></image>'));
      expect(md).not.toMatch(/token|Bearer|Authorization/i);
    });

    it('drops an image with no src rather than writing an empty link', () => {
      expect(canvasFragmentToMarkdown(frag('<image alt="nothing"></image>'))).toBe('');
    });
  });

  describe('a table', () => {
    const TABLE =
      '<table>' +
      '<tableRow><tableHeader><paragraph>Owner</paragraph></tableHeader>' +
      '<tableHeader><paragraph>Status</paragraph></tableHeader></tableRow>' +
      '<tableRow><tableCell><paragraph>Ada</paragraph></tableCell>' +
      '<tableCell><paragraph>Done</paragraph></tableCell></tableRow>' +
      '<tableRow><tableCell><paragraph>Grace</paragraph></tableCell>' +
      '<tableCell><paragraph>Open</paragraph></tableCell></tableRow>' +
      '</table>';

    it('keeps its rows and columns', () => {
      expect(canvasFragmentToMarkdown(frag(TABLE))).toBe(
        ['| Owner | Status |', '| --- | --- |', '| Ada | Done |', '| Grace | Open |'].join('\n'),
      );
    });

    it('does not collapse into one run-together line', () => {
      // The exact shape of the old bug: every cell concatenated in document
      // order, with nothing between them.
      expect(canvasFragmentToMarkdown(frag(TABLE))).not.toContain('OwnerStatus');
    });

    // `Y.XmlFragment.toString()` lowercases every node name, so `tableRow`
    // arrives as `<tablerow>`. Matching the camelCase name is the exact bug
    // that cost every list its structure.
    it('reads the lowercased node names yjs actually serialises', () => {
      const lowered = TABLE.toLowerCase();
      expect(canvasFragmentToMarkdown(frag(lowered))).toContain('| ada | done |');
    });

    it('escapes a pipe in a cell so it does not split the column', () => {
      const md = canvasFragmentToMarkdown(
        frag(
          '<table><tableRow><tableHeader><paragraph>a|b</paragraph></tableHeader></tableRow>' +
            '<tableRow><tableCell><paragraph>c|d</paragraph></tableCell></tableRow></table>',
        ),
      );
      expect(md).toBe(['| a\\|b |', '| --- |', '| c\\|d |'].join('\n'));
    });

    it('writes nothing for a table with no rows', () => {
      expect(canvasFragmentToMarkdown(frag('<table></table>'))).toBe('');
    });
  });
});
