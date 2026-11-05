# Vendored packages

`frontend/package.json` installs these checked-in archives with `file:` pins.

- `connorhoehnslalom-ui-components-2.501.0.tgz` — `@connorhoehnslalom/ui-components`
  2.501.0, installed under the alias `@connorhoehn/ui-components`. Built from
  ui-components `d9d79eba` (branch `audit/agent-discoverability`; not on the
  library's main, which is why this is a tarball and not a git-sha pin).
  SHA-256 `a3ac12f57ae0219aa7fa26f792a78b8f4628235ab27a4ce725ecb6097725fa7d`.

To upgrade: `npm pack` in ui-components, copy the tarball here, point the
`@connorhoehn/ui-components` dependency at it, `npm install`, then delete the
old archive and update this file.
