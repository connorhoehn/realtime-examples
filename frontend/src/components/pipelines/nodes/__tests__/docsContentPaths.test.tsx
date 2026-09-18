// The Docs tab is where someone goes to learn the context shape, and it was
// teaching a level that does not exist. The executor does
// `accumulateContext(node, context, outcome.output)` and stores that under
// `steps[node.id]`, so a step's output IS `context.steps.<id>` — there is no
// `.output` between them. The same wrong shape had already been fixed in the
// condition panel's inline example; this file had four more of it.

import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import docsContent from '../docsContent';

const allDocs = (): string =>
  Object.values(docsContent)
    .map((node) => renderToStaticMarkup(node as React.ReactElement))
    .join('\n');

describe('docsContent context paths', () => {
  it('never teaches a .output level that does not exist', () => {
    const html = allDocs();
    expect(html).not.toMatch(/steps\.[A-Za-z]+\.output/);
    expect(html).not.toMatch(/\$\.\w+\.output\./);
  });

  it('does not tell readers to interpolate context.steps.X.output', () => {
    expect(allDocs()).not.toContain('context.steps.X.output');
  });

  it('describes a vision result field without the run-record prefix', () => {
    // `output.extracted` is the RUN RECORD's shape. In the context it is just
    // `extracted`, and these docs are about wiring the next step.
    expect(allDocs()).not.toContain('output.extracted');
  });

  it('does not claim vision-describe returns an extracted field', () => {
    const describe_ = renderToStaticMarkup(
      docsContent['image:vision-describe'] as React.ReactElement,
    );
    expect(describe_).not.toContain('extracted</code>.');
    expect(describe_).toContain('no <code>extracted</code> field');
  });

  it('does not claim the trigger wraps its payload', () => {
    const trig = renderToStaticMarkup(docsContent.trigger as React.ReactElement);
    // execTrigger returns `output: this.triggerPayload` — the payload itself.
    expect(trig).not.toContain('{ trigger, payload }');
  });

  // `status: 'skipped'` is written in exactly one place in the executor: the
  // cancellation path, accounting for every node it never reached. A branch a
  // condition did not take is not "skipped", it simply never ran.
  it('does not claim an untaken condition branch is marked skipped', () => {
    const cond = renderToStaticMarkup(docsContent.condition as React.ReactElement);
    expect(cond).toContain('only when a run is CANCELLED');
    expect(cond).not.toMatch(/unconnected branches are skipped/);
  });

  // The editor's own handle table gives image-source an `in`, and the handler
  // has no outputKey field at all.
  it('does not claim image-source has no input handle or an outputKey', () => {
    const src = renderToStaticMarkup(docsContent['image-source'] as React.ReactElement);
    expect(src).not.toContain('no input handle');
    expect(src).not.toMatch(/<code>outputKey<\/code> controls/);
    expect(src).toContain('triggerPath');
  });

  // The executor builds an arm as
  // `{ ...context, scatter: { item, index, total, parentStepId }, [alias]: item }`.
  // `$.scatter.item` is real; `$.scatter.<alias>` is not — the same confusion
  // the scatter config pane had.
  it('puts the scatter alias at the root, not under scatter', () => {
    const sc = renderToStaticMarkup(docsContent.scatter as React.ReactElement);
    expect(sc).toContain('resolves to nothing');
    expect(sc).toContain('$.scatter.index');
  });
});