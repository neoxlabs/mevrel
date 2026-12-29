{
  "name": "@mevrel/cli",
  "version": "__VERSION__",
  "description": "Neox CLI · Professional AI code assistant",
  "license": "AGPL-3.0-only",
  "engines": {
    "node": ">=20.0.0"
  },
  "main": "./cli-wrapper.cjs",
  "bin": {
    "mevrel": "./bin/neox",
    "neox": "./bin/neox"
  },
  "files": [
    "bin/",
    "install.cjs",
    "uninstall.cjs",
    "cli-wrapper.cjs",
    "README.md",
    "LICENSE"
  ],
  "scripts": {
    "postinstall": "node install.cjs",
    "preuninstall": "node uninstall.cjs || true"
  },
  "optionalDependencies": {
    "@mevrel/cli-darwin-arm64": "__VERSION__",
    "@mevrel/cli-linux-x64":    "__VERSION__",
    "@mevrel/cli-win32-x64":    "__VERSION__"
  },
  "publishConfig": {
    "access": "public"
  },
  "keywords": [
    "cli",
    "ai",
    "agent",
    "code-assistant"
  ],
  "author": "Mevrel",
  "homepage": "https://github.com/neoxlabs/mevrel",
  "repository": {
    "type": "git",
    "url": "https://github.com/neoxlabs/mevrel"
  }
}
