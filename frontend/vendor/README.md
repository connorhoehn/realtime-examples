# Vendored packages

`frontend/package.json` installs these checked-in archives with `file:` pins.

- `connorhoehnslalom-ui-components-2.504.0.tgz` — `@connorhoehnslalom/ui-components`
  2.504.0, installed under the alias `@connorhoehn/ui-components`. Built from
  ui-components `c5ae0058` (branch `audit/agent-discoverability`; not on the
  library's main, which is why this is a tarball and not a git-sha pin).
  SHA-256 `22142065c6e9f3cb0cd300a886f37bf58cb0da8799ec8257e5061d1482f78e13`.
  Replaces a 2.501.0 archive (`d9d79eba`) whose version number collided with
  a different upstream 2.501.0.

To upgrade: `npm pack` in ui-components, copy the tarball here, point the
`@connorhoehn/ui-components` dependency at it, `npm install`, then delete the
old archive and update this file.
