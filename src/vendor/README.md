# Vendored packages

`src/package.json` (the gateway image) and the root `package.json` install
this archive with `file:` pins.

- `connorhoehn-realtime-modules-0.147.1.tgz` — `@connorhoehn/realtime-modules`
  0.147.1, `npm pack` of realtime-modules `e0a1a80` (tag v0.147.1). SHA-256
  `b11901d8bf4e78feb075135e9e8c00cd8fd49b7d49ace6519b73a6351775c08c`.
  `frontend/vendor` holds a byte-identical copy for the frontend.

To upgrade: `npm pack` in realtime-modules, copy the tarball here and to
`frontend/vendor`, point all three `@connorhoehn/realtime-modules` pins at it,
`npm install` at the root and in `frontend/`, `npm install --package-lock-only`
in `src/`, then delete the old archive and update both READMEs. The Dockerfile
copies this directory into the server dependency stage.
