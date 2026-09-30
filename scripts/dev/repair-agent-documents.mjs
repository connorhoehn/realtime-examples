// scripts/dev/repair-agent-documents.mjs — the backfill for /agent runs whose
// document never reached its conversation (docs/design/agent-loops/verify/VERIFY.md,
// 2026-09-29 evening). The repair itself lives in platform-api
// (src/loop/runDocumentRepair.ts — the same function create time and a Done card's
// status read call); this asks the running pod to do it.
//
//   node scripts/dev/repair-agent-documents.mjs            # dry run: what would be repaired
//   node scripts/dev/repair-agent-documents.mjs --apply    # repair
//   … --run <loop id>                                      # one run only
//
// Env: PLATFORM_API (default http://localhost:13001), ADMIN_TOKEN (default "admin",
// the Tilt pod's VIDEO_ADMIN_TOKEN).
const args = process.argv.slice(2);
const apply = args.includes('--apply');
const runAt = args.indexOf('--run');
const runId = runAt >= 0 ? args[runAt + 1] : '';
const base = process.env.PLATFORM_API ?? 'http://localhost:13001';
const qs = new URLSearchParams({ ...(apply ? { apply: '1' } : {}), ...(runId ? { runId } : {}) });
const res = await fetch(`${base}/api/admin/agent-documents/repair?${qs}`, {
  method: 'POST',
  headers: { authorization: `Bearer ${process.env.ADMIN_TOKEN ?? 'admin'}` },
});
if (!res.ok) {
  console.error(`repair failed: HTTP ${res.status} ${await res.text()}`);
  process.exit(1);
}
const out = await res.json();
console.log(`${apply ? 'applied' : 'dry run'}: ${out.scanned} loop run(s) scanned, ${out.repaired.length} with a document step, ${out.failed.length} failed`);
for (const r of out.repaired) {
  for (const d of r.documents) {
    console.log(`  ${r.loopId}  ${r.channel}  ${d.documentId}  "${d.title}"  ${d.created ? 'created' : 'existing'} · row ${d.document} · card ${d.card}`);
  }
}
for (const f of out.failed) console.log(`  FAILED ${f.loopId}: ${f.error}`);
