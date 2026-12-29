import { describe, it, expect } from 'vitest';
import { countAgentProcessLines } from '../agentProfile.js';

const PS = [
  '/Users/u/.npm-global/lib/node_modules/@anthropic-ai/claude-code/bin/claude.exe daemon run --origin transient --spawned-by {"label":"x"}',
  'claude bg-pty-host --bg-pty-host /tmp/cc-daemon-501/a3/spare/6b.pty.sock 200 50 -- /Users/u/claude.exe',
  '/Users/u/.npm-global/lib/node_modules/@anthropic-ai/claude-code/bin/claude.exe --bg-pty-host /tmp/cc-daemon-501/a3/pty/5d.sock',
  'claude bg-spare --bg-spare /tmp/cc-daemon-501/a3/spare/6b.claim.sock',
  '/Users/u/.npm-global/lib/node_modules/@anthropic-ai/claude-code/bin/claude.exe --session-id 5d648e07-14d1-4efb-b8dd-293fd5556b0a',
  'node /Users/u/.npm-global/bin/claude mcp serve',
  '/usr/bin/grep claude',
  'codex app-server --listen',
  'codex exec --json do it',
];

describe('在跑几个会话进程', () => {
  it('Claude Code: 只数真会话 (claude.exe --session-id), 常驻 / pty 宿主 / mcp 不数', () => {
    expect(countAgentProcessLines(PS).claude_code).toBe(1);
  });
  it('老版 `claude` 命令照样数', () => {
    expect(countAgentProcessLines(['claude', '/opt/homebrew/bin/claude -p hi --output-format stream-json']).claude_code).toBe(2);
  });
  it('Codex: app-server 不数', () => {
    expect(countAgentProcessLines(PS).codex).toBe(1);
  });
});
