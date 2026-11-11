# Vendored packages

`frontend/package.json` installs these checked-in archives with `file:` pins.

- `connorhoehn-ui-components-2.521.0.tgz` — `@connorhoehn/ui-components`
  2.521.0, `npm pack` of ui-components `99ac869b7`, installed under its real name.
  SHA-256 `5719631254a2ea22e3f15b44b2de4ac4bb66a64cbf2524741b4da96230f23ce8`.

- `connorhoehn-realtime-modules-0.148.0.tgz` — `@connorhoehn/realtime-modules`
  0.148.0, `npm pack` of realtime-modules `2ac91c8`, byte-identical to
  `src/vendor/` (see the README there). SHA-256
  `e3ffdb83fddb94f8335052adebb313d7313bfaeafa54c5190d137c3ae5e0645f`.

To upgrade ui-components: `npm pack` in ui-components, copy the tarball here, point the
`@connorhoehn/ui-components` dependency at it, `npm install`, then delete the
old archive and update this file.
