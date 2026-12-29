# `@mevrel/harness`

Swappable Agent Harness protocol, registry, and external runtime adapters for Mevrel.

## Architecture Boundary

- **Host (`SessionCoordinator` / `RuntimeBridge` in `@mevrel/core`)** owns:
  - Session identity, SQLite persistence, and L0 run-state authority (`running` / `paused` / `awaiting_approval` / `awaiting_user`)
  - Unified `EventBus` → Desktop renderer / CLI / Mobile timeline
  - Unified tool-approval cards (`requestApproval`) and checkpoints
- **Harness (`AgentHarness`)** owns:
  - One turn or multi-step agent loop execution
  - Emitting normalized `HarnessEvent`s (`text`, `reasoning`, `tool_call_start`, `tool_call_end`, `edit_file_stream`, `token_usage`, `error`, `run_result`)
  - Runtime-specific session state (Mevrel `AgentRuntimeHost`, Pi `--session`, OpenCode `--session`, ACP/Codex/Claude threads)

## Built-in & Pluggable Harnesses

| ID | Kind | Transport | Default |
|---|---|---|---|
| `mevrel` | `builtin` | Self-developed `@mevrel/core` + `@mevrel/kernel` (`createMevrelBuiltinHarness`) | Yes |
| `pi` | `external` | `PiAgentHarness` (`pi --mode json`) | Opt-in |
| `opencode` | `external` | `OpenCodeAgentHarness` (`opencode run --format json`) | Opt-in |
| `codex` / `claude_code` / `kimi` / `grok` | `external` | Bridged via `wrapChatEngineAsHarness` (`@mevrel/orch`) | Opt-in |

## Resolution Precedence

1. Per-request override (`request.harnessId` or `request.metadata.harnessId`)
2. Per-session binding (`bridge.setSessionHarness(sessionId, 'pi' | 'opencode' | 'mevrel')`)
3. Dynamic resolver hooks (`registerResolver` / legacy `registerChatEngineResolver`)
4. Configured default (`setDefaultHarness` or env `MEVREL_HARNESS` / `NEOX_AGENT_HARNESS`)
5. Built-in fallback (`'mevrel'`)
