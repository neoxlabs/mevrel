# Neox CLI

> Professional AI code assistant — agent loop, tool use, multi-provider routing.

```bash
npm install -g @mevrel/cli
neox --help
```

## Quick start

```bash
neox                          # 启动交互模式
neox -p "fix the login bug"   # 单次任务
neox --model gpt-5.4 ...      # 指定模型
```

## Configuration

See https://mevrel.com/docs for full configuration / authentication / commands.

## How this package is structured

This is a **thin npm wrapper** (20 KB). The actual CLI is a single-file binary
shipped via platform-specific optional dependencies:

- `@mevrel/cli-darwin-arm64`
- `@mevrel/cli-darwin-x64`
- `@mevrel/cli-linux-x64`
- `@mevrel/cli-linux-arm64`
- `@mevrel/cli-win32-x64`

`npm install` only downloads the binary for your platform (~60-100 MB).

Same distribution model as `@anthropic-ai/claude-code`.

## License

AGPL-3.0-only · © Mevrel · source: https://github.com/neoxlabs/mevrel
