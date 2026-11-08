#!/usr/bin/env node
/**
 * Local demo only. Registers the durable compute-authority row that
 * `seed-active-now-scenario.mjs`'s "Coverage checks" effort needs in order to
 * actually render.
 *
 * WHY THIS IS A SEPARATE SCRIPT. `seed-active-now-scenario.mjs` ingests a
 * `cloud-compute` source event into platform-api declaring a cloud terminal
 * (`boxId: R.box`). That alone is not enough: before platform-api discloses
 * any `terminal` node to a viewer it asks a compute authority at
 * `WORK_GRAPH_COMPUTE_SOURCE_URL` ("is this box real, and who owns it?") and
 * fails closed if that authority is unset or says no
 * (platform-api/src/work-graph/runtime.ts, DynamoSourceAclAdapter.authorizeRef
 * for source === 'cloud-compute'). The real authority is aws-agentcore's
 * middleware (`/internal/work-graph/compute-capabilities/authorize`), and it
 * answers from its own in-memory devbox-fleet registry — a store this repo
 * has no other way to reach. This script is that seam: it registers one fleet
 * box, by the same id the main seed already declared, directly against the
 * middleware's dev-only fixture route
 * (`aws-agentcore/middleware/src/routes/internal-work-graph-compute.ts`,
 * `POST .../fixtures/register-box`) so the authority can answer honestly
 * instead of platform-api being unable to reach it at all.
 *
 * Run AFTER (or before — order doesn't matter; disclosure is checked live on
 * every graph read, not at ingest time) `seed-active-now-scenario.mjs`:
 *
 *   node scripts/seed-active-now-compute.mjs
 *   node scripts/seed-active-now-compute.mjs --owner dev-carol --viewer dev-frank
 *
 * Each box is also registered as explicitly SHARED with `--viewer` (default
 * dev-frank, matching the main seed's default), via the same fixture route's
 * `sharedWith` field. Without it the compute authority still discloses the
 * nodes' EXISTENCE to a non-owner viewer, but caps them at 'summary'
 * (compute-capability-sessions.ts's `directAccess` used to be owner-only) —
 * so the terminal card rendered with no lines/badge/footer even though the
 * work-graph sharing grant itself said 'details'. `.share()` is the source's
 * own, independent confirmation that this named viewer is real, mirroring
 * the conversation/document adapters' real-membership checks.
 *
 * TWO boxes, not one. The seeded event also declares a `projectId`
 * ("WORK-144 · Coverage"), and the reducer that turns a cloud-compute event
 * into graph nodes (@connorhoehn/realtime-modules's projectEvent.js)
 * projects that into its OWN node, of kind `project` — the anchor
 * `deriveWorkEfforts` groups the whole "Coverage checks" effort around
 * (WORK_EFFORT_ANCHOR_KINDS = ['project','task','meeting']). That project
 * node is itself `cloud-compute`-sourced, and platform-api's
 * `sourceOwnedResourceId` has no special case for node kind `project` (only
 * `terminal` → `box:<id>` and `run` → `job:<id>`), so it falls through to
 * trying the resourceId AS a box or job id verbatim. Concretely: without a
 * second box registered under the project's own id, the terminal node can
 * disclose but the project anchor it hangs off cannot, and the whole effort
 * stays invisible. So this script registers one box per resource id the
 * ingested event named (boxId AND projectId), not just the terminal.
 *
 * Idempotent: registerBox() on the middleware side no-ops when an id already
 * exists, and this script never resets or deletes anything.
 */
import { SERVICE_AUTH_HEADER, signEnvelope } from '@connorhoehn/service-runtime';

const MIDDLEWARE_URL = process.env.AGENTCORE_MIDDLEWARE_URL || 'http://localhost:14030';
for (const url of [MIDDLEWARE_URL]) {
  if (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname)) {
    throw new Error('This seed is restricted to local development.');
  }
}

function flag(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index < 0 ? fallback : process.argv[index + 1];
}
const OWNER = flag('owner', 'dev-connor');
const VIEWER = flag('viewer', 'dev-frank');
// Must match SERVICE_AUTH_SECRET (or WORK_GRAPH_SERVICE_AUTH_SECRET) on both
// platform-api and the middleware — see Tiltfile's `agentcore-middleware`
// resource and `platformApi.env.WORK_GRAPH_COMPUTE_SOURCE_URL` block.
const SERVICE_SECRET = process.env.SERVICE_AUTH_SECRET || 'local-dev-service-auth-secret-0123456789';

/** Same local-day anchoring as seed-active-now-scenario.mjs's `R.box` /
 * `R.project`, so the two scripts agree on resource ids without either
 * importing the other. */
const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const localDay = new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(new Date());
const RESOURCES = [
  { id: `active-now-${localDay}-cloud-terminal`, label: 'Cloud terminal' },
  { id: `active-now-${localDay}-work-144`, label: 'WORK-144 · Coverage' },
];

async function registerBox({ id, label }) {
  const body = { id, ownerId: OWNER, label, sharedWith: [VIEWER] };
  const response = await fetch(`${MIDDLEWARE_URL}/internal/work-graph/compute-capabilities/fixtures/register-box`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      // Signed as aws-agentcore, not platform-api: this route is
      // aws-agentcore seeding its own registry, never a call platform-api
      // itself would make. See the route's allowedServices comment.
      [SERVICE_AUTH_HEADER]: signEnvelope(body, { secret: SERVICE_SECRET, serviceId: 'aws-agentcore' }),
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    throw new Error(`register-box ${id}: ${response.status} ${await response.text()}`);
  }
  return (await response.json()).box;
}

async function main() {
  for (const resource of RESOURCES) {
    const box = await registerBox(resource);
    console.log(`Registered compute box ${box.id} (owner ${box.ownerId}, status ${box.status}, shared with ${VIEWER}) on ${MIDDLEWARE_URL}.`);
  }
  console.log('platform-api can now honestly disclose the "Coverage checks" terminal + project nodes at \'details\' for this viewer.');
}

main().then(
  () => process.exit(0),
  (error) => { console.error(error.message); process.exit(1); },
);
