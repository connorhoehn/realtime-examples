// e2e/verifiers/smoke.ts
//
// One-shot live-cluster smoke for the three verifiers. Not part of the
// Playwright suite — run after editing a verifier to confirm it still
// talks to Tilt's services:
//
//   cd e2e && npx tsx verifiers/smoke.ts
//
// Exits 0 on success, 1 on any failure. Prints PASS / FAIL per check.

import { SfuVerifier } from './sfuVerifier';
import { DdbVerifier } from './ddbVerifier';
import { RedisVerifier } from './redisVerifier';

let failed = 0;
const ok = (name: string, info = ''): void => {
  // eslint-disable-next-line no-console
  console.log(`  PASS  ${name}${info ? ' — ' + info : ''}`);
};
const fail = (name: string, err: unknown): void => {
  failed++;
  const msg = err instanceof Error ? err.message : String(err);
  // eslint-disable-next-line no-console
  console.log(`  FAIL  ${name}: ${msg}`);
};

async function main(): Promise<void> {
  // eslint-disable-next-line no-console
  console.log('SFU verifier:');
  try {
    const sfu = new SfuVerifier();
    const channels = await sfu.channels();
    ok('SfuVerifier.channels()', `${channels.length} channel(s)`);
  } catch (e) {
    fail('SfuVerifier.channels()', e);
  }

  // eslint-disable-next-line no-console
  console.log('DDB verifier:');
  try {
    const ddb = new DdbVerifier();
    const bindings = await ddb.listCallBindings();
    ok('DdbVerifier.listCallBindings()', `${bindings.length} binding(s)`);
  } catch (e) {
    fail('DdbVerifier.listCallBindings()', e);
  }

  // eslint-disable-next-line no-console
  console.log('Redis verifier:');
  const redis = new RedisVerifier();
  try {
    const count = await redis.getStreamCounter('default');
    ok('RedisVerifier.getStreamCounter("default")', `value=${count}`);
  } catch (e) {
    fail('RedisVerifier.getStreamCounter("default")', e);
  }
  await redis.close();

  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => {
  // eslint-disable-next-line no-console
  console.error('smoke fatal:', e);
  process.exit(1);
});
