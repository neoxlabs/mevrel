# Mevrel CLI

AI agent in your terminal.

```bash
npm install -g @mevrel/cli
neox
```

Or without npm:

```bash
# macOS / Linux
curl -fsSL https://mevrel.com/install.sh | sh
```

```powershell
# Windows
irm https://mevrel.com/install.ps1 | iex
```

This package is a small installer. On install (or first run) it downloads the Mevrel CLI
for your platform from `dl.mevrel.com`, verifies its SHA-256, and places it in
`~/.neox/bin`. Proxies set via `HTTPS_PROXY` are honored.

Website: https://mevrel.com

© Mevrel. All rights reserved.
