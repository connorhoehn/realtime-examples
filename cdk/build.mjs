// Builds the package: compile lib/*.ts, flatten to dist/, copy the schema manifest next to them.
import { execSync } from 'node:child_process';
import { cpSync, rmSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url));
rmSync(join(here, 'build'), { recursive: true, force: true });
rmSync(join(here, 'dist'), { recursive: true, force: true });
execSync('npx tsc -p cdk/tsconfig.json', { cwd: join(here, '..'), stdio: 'inherit' });
mkdirSync(join(here, 'dist'));
cpSync(join(here, 'build', 'lib'), join(here, 'dist'), { recursive: true });
cpSync(join(here, 'build', 'cdk', 'src'), join(here, 'dist'), { recursive: true });
rmSync(join(here, 'build'), { recursive: true, force: true });
cpSync(join(here, '..', 'infra', 'dynamodb-schemas.json'), join(here, 'dist', 'dynamodb-schemas.json'));
for (const f of ['index.js', 'index.d.ts']) {
  const p = join(here, 'dist', f);
  writeFileSync(p, readFileSync(p, 'utf8').replace(/\.\.\/\.\.\/lib\//g, './'));
}
const at = join(here, 'dist', 'application-tables.js');
writeFileSync(at, readFileSync(at, 'utf8').replace("../infra/dynamodb-schemas.json", './dynamodb-schemas.json'));
