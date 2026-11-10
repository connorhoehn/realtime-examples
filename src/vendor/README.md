# Vendored packages

`src/package.json` (the gateway image) and the root `package.json` install
this archive with `file:` pins.

- `connorhoehn-realtime-modules-0.147.0.tgz` — `@connorhoehn/realtime-modules`
  0.147.0, `npm pack` of realtime-modules `8a9f51c` (tag v0.147.0). SHA-256
  `2380873479d9dd9d37ac4881785f1cafa9c084ce1b9bccfaa54c3bf19f16d611`.
  `frontend/vendor` holds a byte-identical copy for the frontend.

To upgrade: `npm pack` in realtime-modules, copy the tarball here and to
`frontend/vendor`, point all three `@connorhoehn/realtime-modules` pins at it,
`npm install` at the root and in `frontend/`, `npm install --package-lock-only`
in `src/`, then delete the old archive and update both READMEs. The Dockerfile
copies this directory into the server dependency stage.
