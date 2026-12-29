# @mevrel/core

**Neox Agent Core** · closed-source runtime engine powering
[`@mevrel/cli`](https://www.npmjs.com/package/@mevrel/cli) and
[`@mevrel/sdk`](https://www.npmjs.com/package/@mevrel/sdk).

## What's inside

- `RuntimeOrchestrator` · multi-step agent loop with tool calling
- Sub-agent scheduling + cross-process checkpoint
- Battery-included tools (fs / shell / web / git / MCP bridge)
- Platform service abstraction (Node + Electron)
- Headless agent server (Hono-based)
- Multi-provider LLM client (Anthropic / OpenAI / DeepSeek / Kimi / GLM / Gemini / Doubao / OpenAI-compat)
- Short-term memory + project memory V2 + background agent manager

## Install

Usually you don't install `@mevrel/core` directly. It ships as a peer
dependency of:

- `@mevrel/cli` — end-user CLI
- `@mevrel/sdk` — developer SDK

If you genuinely need to talk to the low-level runtime:

```bash
npm install @mevrel/core
```

## Distribution

This package ships **compiled `.js` + `.d.ts`** (tarball contains `dist/` only,
no TypeScript source). The runtime engine source is closed.

- Works on Node 20+ and Electron 28+
- No runtime dependency on `ts-node` / `tsx` / type-stripping
- `prepack` hook runs `tsc` before every npm publish

## License

Proprietary · closed-source · see [UNLICENSED](https://docs.npmjs.com/cli/v10/configuring-npm/package-json#license).

Repository hosting the public SDK / CLI wrappers:
[`neoxlabs/mevrel/tree/main/packages/sdk`](https://github.com/neoxlabs/mevrel/tree/main/packages/sdk) ·
[`neoxlabs/mevrel/tree/main/apps/cli`](https://github.com/neoxlabs/mevrel/tree/main/apps/cli).
