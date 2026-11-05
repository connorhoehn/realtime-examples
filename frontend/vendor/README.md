# Vendored packages

`frontend/package.json` installs these checked-in archives with `file:` pins.

- `connorhoehnslalom-ui-components-2.505.0.tgz` — `@connorhoehnslalom/ui-components`
  2.505.0, installed under the alias `@connorhoehn/ui-components`. Built from
  ui-components `558609b3` (branch `audit/agent-discoverability`; not on the
  library's main, which is why this is a tarball and not a git-sha pin).
  SHA-256 `5913f3604dbcfd122be4f1953341ed2d982d0c565e3625ed5d54ace19065c4ef`.
  The package ships its `CHANGELOG.md`. History: 2.504.0 (`c5ae0058`) before
  it; the first vendored archive, 2.501.0 (`d9d79eba`), collided with a
  different upstream 2.501.0.

To upgrade: `npm pack` in ui-components, copy the tarball here, point the
`@connorhoehn/ui-components` dependency at it, `npm install`, then delete the
old archive and update this file.
