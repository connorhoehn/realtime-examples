# Vendored packages

`src/package.json` (the gateway image) and the root `package.json` install
this archive with `file:` pins.

- `connorhoehn-realtime-modules-0.146.3.tgz` — `@connorhoehn/realtime-modules`
  0.146.3, `npm pack` of realtime-modules `6caf17e` (main). SHA-256
  `0ca3de42562a78eb3b57135ebb89e557c4837a22be91f888e4af539d60f8252c`.
  `frontend/vendor` holds a byte-identical copy for the frontend.

To upgrade: `npm pack` in realtime-modules, copy the tarball here and to
`frontend/vendor`, point all three `@connorhoehn/realtime-modules` pins at it,
`npm install` at the root and in `frontend/`, `npm install --package-lock-only`
in `src/`, then delete the old archive and update both READMEs. The Dockerfile
copies this directory into the server dependency stage.
