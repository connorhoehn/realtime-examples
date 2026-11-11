# Vendored packages

`frontend/package.json` installs these checked-in archives with `file:` pins.

- `connorhoehn-ui-components-2.522.0.tgz` — `@connorhoehn/ui-components`
  2.522.0, `npm pack` of ui-components `0879a6ccd` (branch `fix/call-controls-a11y`), installed under its real name.
  SHA-256 `0dbad80b17d0f612e9dcb88993aa46184a3751cafaf523ab29b8abcf12858cc1`.

- `connorhoehn-realtime-modules-0.148.0.tgz` — `@connorhoehn/realtime-modules`
  0.148.0, `npm pack` of realtime-modules `2ac91c8`, byte-identical to
  `src/vendor/` (see the README there). SHA-256
  `e3ffdb83fddb94f8335052adebb313d7313bfaeafa54c5190d137c3ae5e0645f`.

To upgrade ui-components: `npm pack` in ui-components, copy the tarball here, point the
`@connorhoehn/ui-components` dependency at it, `npm install`, then delete the
old archive and update this file.
