# @mevrel/cli-__PLATFORM__

> Platform-specific binary for [@mevrel/cli](https://npmjs.com/@mevrel/cli) — **__PLATFORM__**.

**Do not install this package directly.** It's an optional dependency of
`@mevrel/cli`. `npm install -g @mevrel/cli` picks the right platform
package automatically.

## Contents

- `__EXE_NAME__` — Bun single-file executable. Contains the entire Neox CLI
  bundled with the Bun runtime. No JavaScript source is exposed.

Built with `bun build --compile --target=bun-__BUN_TARGET__`.

## License

AGPL-3.0-only · © Mevrel · source: https://github.com/neoxlabs/mevrel
