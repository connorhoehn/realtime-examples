import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('compute capability route registration', () => {
  it('lazy-loads the bounded session page at the source-issued path', () => {
    const appSource = readFileSync(resolve(process.cwd(), 'src/app/App.tsx'), 'utf8');
    expect(appSource).toContain("import('../work-graph/ComputeCapabilitySessionPage')");
    const start = appSource.indexOf('<Route path="/social/work-graph/compute/:personId/:requestKey/:sessionId"');
    expect(start).toBeGreaterThan(-1);
    expect(appSource.slice(start, start + 300)).toMatch(/<ComputeCapabilitySessionPage\s*\/>/);
  });
});
