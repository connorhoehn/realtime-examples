# Vendored packages

`src/package.json` (the gateway image) and the root `package.json` install
this archive with `file:` pins.

- `connorhoehn-realtime-modules-0.146.0.tgz` — `@connorhoehn/realtime-modules`
  0.146.0, `npm pack` of realtime-modules `d4c367c` (main). SHA-256
  `bc1aae9d33fc9d9a2989a5684961a451db9ae59623ef75e118fa1faab7d539d8`.
  `frontend/vendor` holds a byte-identical copy for the frontend.

To upgrade: `npm pack` in realtime-modules, copy the tarball here and to
`frontend/vendor`, point all three `@connorhoehn/realtime-modules` pins at it,
`npm install` at the root and in `frontend/`, `npm install --package-lock-only`
in `src/`, then delete the old archive and update both READMEs. The Dockerfile
copies this directory into the server dependency stage.
