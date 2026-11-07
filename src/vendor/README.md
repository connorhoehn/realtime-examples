# Vendored packages

`src/package.json` (the gateway image) and the root `package.json` install
this archive with `file:` pins.

- `connorhoehn-realtime-modules-0.146.2.tgz` — `@connorhoehn/realtime-modules`
  0.146.2, `npm pack` of realtime-modules `d173cf3` (main). SHA-256
  `5680f9418247b65eb08347b3fe266b310d1ea61716b84e43c9ce8ba6f3fb9a31`.
  `frontend/vendor` holds a byte-identical copy for the frontend.

To upgrade: `npm pack` in realtime-modules, copy the tarball here and to
`frontend/vendor`, point all three `@connorhoehn/realtime-modules` pins at it,
`npm install` at the root and in `frontend/`, `npm install --package-lock-only`
in `src/`, then delete the old archive and update both READMEs. The Dockerfile
copies this directory into the server dependency stage.
