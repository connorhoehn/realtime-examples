import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const appSource = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), '../../app/App.tsx'),
  'utf8',
);

describe('Work Graph full-page route registration', () => {
  it('lazy-loads the standalone authorized Work Graph page', () => {
    expect(appSource).toContain("import('../work-graph/WorkGraphFullPage')");
    const start = appSource.indexOf('<Route path="/social/work-graph/:personId"');
    expect(start).toBeGreaterThan(-1);
    const route = appSource.slice(start, appSource.indexOf('} />', start));
    expect(route).toMatch(/<WorkGraphFullPage\s*\/>/);
    expect(route).not.toMatch(/<MessagesPage\b/);
  });
});
