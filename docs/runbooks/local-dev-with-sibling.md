# Local dev with a sibling repo (npm link)

Replaces the Tilt-rsync-as-sibling-dep workflow that was deleted
2026-05-28. Use this when you need to iterate on a sibling repo
(`realtime-modules`, `ui-components`, `distributed-core`,
`event-catalog`, `service-runtime`, `message-queue`) and have the
realtime-examples pick up the changes immediately.

## Background

Both `package.json` (root + `src/` + `frontend/`) pin every sibling
via a `github:...#<tag>` reference. The Dockerfile installs from those
tags during `tilt up`. That works fine for routine work — you just bump
the tag pin when a sibling cuts a release.

For tight inner-loop work (you're actively editing both the gateway and
a sibling at the same time), `github:` pins are too slow because every
sibling change requires a tag + push + bump cycle. `npm link` solves
that without touching tracked files in either repo.

## Pattern (per sibling)

```bash
# 1. Build the sibling once so dist/ exists.
cd ~/Projects/realtime-modules
npm install
npm run build
npm link              # registers @connorhoehn/realtime-modules globally

# 2. Link it into the gateway target that consumes it.
#    Gateway server consumes from src/, frontend from frontend/.
cd ~/Projects/realtime-examples/src
npm link @connorhoehn/realtime-modules

cd ~/Projects/realtime-examples/frontend
npm link @connorhoehn/realtime-modules
```

`npm link` writes a symlink under `node_modules/` and DOES NOT modify
either repo's tracked files. To unlink:

```bash
cd ~/Projects/realtime-examples/src && npm unlink --no-save @connorhoehn/realtime-modules && npm install
```

## Live rebuild on sibling changes

`npm link` shows the sibling's `dist/`, not `src/`. To pick up source
edits without a manual `npm run build`, run the sibling's watch script:

```bash
cd ~/Projects/realtime-modules
npm run build -- --watch    # or `npm run dev` if defined
```

Now `frontend` Vite + the gateway's `ts-node` dev server will see new
`dist/` output on every save.

## Inside the Tilt Docker build

`tilt up` rebuilds the gateway image via `docker_build`. Docker can't
follow `npm link` symlinks across the build context boundary — the
image install always uses the `github:` pin.

To test a sibling inside the cluster image, either:

1. Bump the `github:` tag pin to a temp commit on a branch you've pushed
   (`github:connorhoehn/realtime-modules#abc1234`), then `tilt up`. Bump
   back to a real tag when done.
2. OR run gateway server out of cluster (`npm run dev:gw`) so it uses
   your linked sibling directly; only the frontend (running outside the
   image via `frontend-dev` resource) needs the link.

## What we DON'T do anymore

The old workflow rsynced each sibling into `.<name>/` inside the
gateway repo, then ran `scripts/normalize-rsynced-siblings.mjs` to
rewrite the rsynced copy's `package.json` to swap `github:` deps for
`file:./.X` deps. Effects we no longer want:

- 450MB+ of untracked siblings accumulated at the gateway repo root
- Sibling repos' tracked `package.json` + `package-lock.json` got
  silently mutated whenever `tilt up` ran (the mutation happened in the
  rsynced COPY, but the rsync also picked up dirty siblings when
  starting from a clean repo on the next clone, leading to subtle drift)
- The Dockerfile baked the mutated state into images via `--install-links=true`,
  which had its own resolution oddities at runtime

If you find a case where `npm link` doesn't work for your inner loop,
file an issue rather than reintroducing the rsync workflow.
