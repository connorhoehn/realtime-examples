# Vendored packages

`frontend/package.json` installs these checked-in archives with `file:` pins.

- `connorhoehn-ui-components-2.509.0.tgz` — `@connorhoehn/ui-components`
  2.509.0, installed under its real name (the old-scope alias is gone).
  SHA-256 `71333f3dbc539b71fec60a9be88c30799472a7a9d9bdb874951e8d2b30f00fde`.

- `connorhoehn-realtime-modules-0.147.1.tgz` — `@connorhoehn/realtime-modules`
  0.147.1, `npm pack` of realtime-modules `e0a1a80` (tag v0.147.1), byte-identical to
  `src/vendor/` (see the README there). SHA-256
  `b11901d8bf4e78feb075135e9e8c00cd8fd49b7d49ace6519b73a6351775c08c`.

To upgrade ui-components: `npm pack` in ui-components, copy the tarball here, point the
`@connorhoehn/ui-components` dependency at it, `npm install`, then delete the
old archive and update this file.
