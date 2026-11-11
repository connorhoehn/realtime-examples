# Vendored packages

`src/package.json` (the gateway image) and the root `package.json` install
this archive with `file:` pins.

- `connorhoehn-realtime-modules-0.148.0.tgz` — `@connorhoehn/realtime-modules`
  0.148.0, `npm pack` of realtime-modules `2ac91c8`. SHA-256
  `e3ffdb83fddb94f8335052adebb313d7313bfaeafa54c5190d137c3ae5e0645f`.
  `frontend/vendor` holds a byte-identical copy for the frontend.

To upgrade: `npm pack` in realtime-modules, copy the tarball here and to
`frontend/vendor`, point all three `@connorhoehn/realtime-modules` pins at it,
`npm install` at the root and in `frontend/`, `npm install --package-lock-only`
in `src/`, then delete the old archive and update both READMEs. The Dockerfile
copies this directory into the server dependency stage.
