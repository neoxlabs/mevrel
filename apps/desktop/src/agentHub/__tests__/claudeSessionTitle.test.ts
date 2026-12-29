/**
 * 11-28 晚 会话页标题: 用户看到「This session is being continued…」和一串「（没有标题）」。
 *   续接摘要不当标题 (取后面第一条真用户消息); 只敲过斜杠命令的用那条命令当标题。临时目录造会话文件, 不碰本机。
 */
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { dshTitleOf, listAgentSessions } from '../agentProfile.js';

describe('DSH 会话标题 (原来是目录名「up / up / up」)', () => {
  it('Neox 派活的开头一段跳过, 有「任务：」取那一行', () => {
    expect(dshTitleOf('You are one member of a team coordinated by Neox. When done, reply.\n\n仓库路径：/tmp/x\n\n任务：实现命令行入口和 pytest 测试。开工前先读')).toBe('实现命令行入口和 pytest 测试。开工前先读');
  });
  it('普通消息取第一行; 运行时快照 / 注入的不算', () => {
    expect(dshTitleOf('\n修一下登录页\n顺便看看样式')).toBe('修一下登录页');
    expect(dshTitleOf('Current runtime context. This snapshot supersedes …')).toBeNull();
    expect(dshTitleOf('<system-reminder>x</system-reminder>')).toBeNull();
  });
});

function mk(lines: object[]): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nx-cst-'));
  const proj = path.join(dir, 'projects', '-tmp-x');
  fs.mkdirSync(proj, { recursive: true });
  fs.writeFileSync(path.join(proj, 'a.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  return dir;
}
const user = (content: unknown, extra: object = {}) => ({ type: 'user', cwd: '/tmp/x', timestamp: '2026-11-28T10:00:00Z', message: { role: 'user', content }, ...extra });

describe('Claude 会话标题', () => {
  it('续接摘要跳过, 用后面那条真消息', () => {
    const dir = mk([user('This session is being continued from a previous conversation that ran out of context. …'), user('把升级页做完')]);
    expect(listAgentSessions('claude_code', dir)[0].title).toBe('把升级页做完');
  });
  it('只有续接摘要 → 「接着上一段对话」', () => {
    const dir = mk([user([{ type: 'text', text: 'This session is being continued from a previous conversation …' }])]);
    expect(listAgentSessions('claude_code', dir)[0].title).toBe('（接着上一段对话）');
  });
  it('只敲过斜杠命令 → 用命令当标题', () => {
    const dir = mk([
      user('<local-command-caveat>The command below was run directly in Claude Code</local-command-caveat>', { isMeta: true }),
      user('<command-name>/model</command-name>\n<command-message>model</command-message>'),
    ]);
    expect(listAgentSessions('claude_code', dir)[0].title).toBe('/model');
  });
  it('什么都没有 → 「没有标题」', () => {
    const dir = mk([{ type: 'file-history-snapshot' }]);
    expect(listAgentSessions('claude_code', dir)[0].title).toBe('（没有标题）');
  });
});
