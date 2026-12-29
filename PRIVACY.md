# Privacy — Mevrel Open

Mevrel Open sends no telemetry. It makes no connection to our servers unless you take an action that needs one.

Every statement below links to the code that implements it. If you change one of those files, update this page in the same commit.

## Checking it yourself

Open **Settings → Network activity**. The page is generated from the same registry the code consults before connecting: `packages/kernel/src/platform/networkActivity.ts`, `NETWORK_CATEGORIES`. It also shows every connection made since launch, with time, category and host. That list is kept in memory and cleared when you quit.

## What this edition turns off

`packages/kernel/src/platform/distribution.ts` sets `officialServices: false` and `autoUpdate: false`. As a result:

- **Crash and freeze reports are never sent.** `isCrashReportEnabled()` returns false (`packages/platform/src/platform/crashReport/reporter.ts`). Freezes are only written to `~/.mevrel-open/logs/hang.log` on your computer (`apps/desktop/src/ui/electron/bootstrap/hangMonitor.ts`).
- **No route speed test.** `installEdgeRouting()` returns before any probe (`packages/platform/src/platform/edgeRoute.ts`).
- **No automatic update checks.** `setupAutoUpdate()` returns immediately (`apps/desktop/src/ui/electron/autoUpdate.ts`). If you click **Check for updates** under About, the app reads the public GitHub releases page once (`apps/desktop/src/ui/electron/ipc/updateHandlers.ts`, `checkGithubRelease`).
- **The phone link through our relay is off by default.** This covers the online status, the device check-in and the session-list sync. They run only if you turn on **Phone link** under Settings → Network activity (`networkActivity.ts`, the `relay` category with `defaultOn: false`). Even then:
  - The device check-in timer starts only after you sign in (`apps/desktop/src/ui/electron/ipc/authHandlers.ts`, `startDeviceAnnounceHeartbeat`).
  - Session titles are encrypted end to end (`apps/desktop/src/ui/electron/mobile-bridge/sessionIndexUploader.ts`).
- **A self-hosted relay connects only to the address you configure** (`apps/desktop/src/ui/electron/mobile-bridge/selfHostedRelay.ts`).

## Connections that happen only when you act

| Connection | When | What is sent |
|---|---|---|
| Model providers you configure | When you send a message | The conversation, tool results and your API key, sent directly to that provider (`packages/kernel/src/models/*`) |
| External agent CLIs (Claude Code, Codex…) | When you delegate a task | The task. The CLI then connects to its own service (`apps/desktop/src/plugins/externalAgent/runner.ts`) |
| Agent tools | When the agent searches the web, opens a page or calls a remote MCP server | Search terms, URLs and tool arguments (`packages/core/src/tools/webTools.ts`) |
| Plugin store (`mevrel.com`) | Only while the Plugins page is open, or while you install or update a plugin. No account is needed | Search terms, plugin names and versions (`apps/desktop/src/plugins/marketplace/`) |

## What stays on your computer

- **Settings and provider keys.** These are in `~/.mevrel-open/config.json`, and API keys are encrypted at rest (`packages/platform/src/utils/apiKeyCrypto.ts`).
- **Conversations.** They are in a local SQLite database, `~/.mevrel-open/neox.db` (`packages/platform/src/platform/database.ts`).
- **Erasing secrets before sending.** The **Erase passwords and keys before sending** option is on by default. Before a message leaves the app, passwords, API keys and tokens in it are replaced with `<REDACTED>` (`apps/desktop/src/ui/renderer/utils/piiFilter.ts`, called from `apps/desktop/src/ui/renderer/app/NeoxRuntimeBridge.tsx` before `sendMessage`).
