# Vendored packages

`frontend/package.json` installs these checked-in archives with `file:` pins.

- `connorhoehnslalom-ui-components-2.506.0.tgz` — `@connorhoehnslalom/ui-components`
  2.506.0, installed under the alias `@connorhoehn/ui-components`. Built from
  ui-components `325ec77d` (branch `audit/agent-discoverability`; not on the
  library's main, which is why this is a tarball and not a git-sha pin).
  SHA-256 `355781ae1d9c7a5c521294e2e1b56b4864aa463c01e61e55e0850df79e9644f9`.
  History: 2.505.0 (`558609b3`), 2.504.0 (`c5ae0058`); the first vendored
  archive, 2.501.0 (`d9d79eba`), collided with a different upstream 2.501.0.

- `connorhoehn-realtime-modules-0.146.3.tgz` — `@connorhoehn/realtime-modules`
  0.146.3, `npm pack` of realtime-modules `6caf17e` (main), byte-identical to
  `src/vendor/` (see the README there). SHA-256
  `0ca3de42562a78eb3b57135ebb89e557c4837a22be91f888e4af539d60f8252c`.

To upgrade ui-components: `npm pack` in ui-components, copy the tarball here, point the
`@connorhoehn/ui-components` dependency at it, `npm install`, then delete the
old archive and update this file.
