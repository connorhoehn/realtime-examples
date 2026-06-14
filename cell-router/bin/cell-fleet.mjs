#!/usr/bin/env node
// cell-fleet — operator CLI for the cell-router control plane.
// Thin process wrapper over the testable core in dist/fleet-cli.js.
//
//   node bin/cell-fleet.mjs status   --router http://cell-router:8088
//   node bin/cell-fleet.mjs drain cell-3 --token "$CELL_ROUTER_ADMIN_TOKEN"
//
// Build first (`npm run build`) so dist/ exists.
import { runCellFleet } from '../dist/fleet-cli.js';

const code = await runCellFleet(process.argv.slice(2), {
    fetchImpl: globalThis.fetch,
    env: process.env,
    log: (s) => console.log(s),
    err: (s) => console.error(s),
});
process.exit(code);
