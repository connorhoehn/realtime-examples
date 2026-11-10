# Vendored packages

`frontend/package.json` installs these checked-in archives with `file:` pins.

- `connorhoehn-ui-components-2.509.0.tgz` — `@connorhoehn/ui-components`
  2.509.0, installed under its real name (the old-scope alias is gone).
  SHA-256 `71333f3dbc539b71fec60a9be88c30799472a7a9d9bdb874951e8d2b30f00fde`.

- `connorhoehn-realtime-modules-0.147.0.tgz` — `@connorhoehn/realtime-modules`
  0.147.0, `npm pack` of realtime-modules `8a9f51c` (tag v0.147.0), byte-identical to
  `src/vendor/` (see the README there). SHA-256
  `2380873479d9dd9d37ac4881785f1cafa9c084ce1b9bccfaa54c3bf19f16d611`.

To upgrade ui-components: `npm pack` in ui-components, copy the tarball here, point the
`@connorhoehn/ui-components` dependency at it, `npm install`, then delete the
old archive and update this file.
