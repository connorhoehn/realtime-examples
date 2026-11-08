# Vendored packages

`frontend/package.json` installs these checked-in archives with `file:` pins.

- `connorhoehn-ui-components-2.509.0.tgz` — `@connorhoehn/ui-components`
  2.509.0, installed under its real name (the old-scope alias is gone).
  SHA-256 `71333f3dbc539b71fec60a9be88c30799472a7a9d9bdb874951e8d2b30f00fde`.

- `connorhoehn-realtime-modules-0.146.3.tgz` — `@connorhoehn/realtime-modules`
  0.146.3, `npm pack` of realtime-modules `6caf17e` (main), byte-identical to
  `src/vendor/` (see the README there). SHA-256
  `0ca3de42562a78eb3b57135ebb89e557c4837a22be91f888e4af539d60f8252c`.

To upgrade ui-components: `npm pack` in ui-components, copy the tarball here, point the
`@connorhoehn/ui-components` dependency at it, `npm install`, then delete the
old archive and update this file.
