import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { claudeProjectDirName, listClaudeSessions, listCodexSessions, parseCodexHead } from '../sessionImport.js';

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nx-sess-')));

describe('导入已有会话 (V-20)', () => {
  it('Codex: session_meta 取 id / 目录 / 时间, 第一句跳过 <environment_context>', () => {
    const s = parseCodexHead([
      JSON.stringify({ type: 'session_meta', timestamp: '2026-11-20T01:00:00Z', payload: { id: 'th-1', cwd: '/r', timestamp: '2026-11-20T01:00:00Z' } }),
      JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>x</environment_context>' }] } }),
      JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '把登录页改一下' }] } }),
    ].join('\n'));
    expect(s).toEqual({ id: 'th-1', cwd: '/r', at: Date.parse('2026-11-20T01:00:00Z'), title: '把登录页改一下' });
  });

  it('Codex: 按日期目录倒序, 只要这个项目 (含子目录) 的', () => {
    const home = tmp(); const repo = tmp();
    const put = (day: string, id: string, cwd: string) => {
      const d = path.join(home, 'sessions', '2026', '11', day); fs.mkdirSync(d, { recursive: true });
      fs.writeFileSync(path.join(d, `rollout-${id}.jsonl`), JSON.stringify({ type: 'session_meta', payload: { id, cwd, timestamp: `2026-11-${day}T00:00:00Z` } }) + '\n');
    };
    put('20', 'a', repo); put('22', 'b', path.join(repo, 'sub')); put('23', 'c', '/elsewhere');
    expect(listCodexSessions({ codexHome: home, cwd: repo }).map((s) => s.id)).toEqual(['b', 'a']);
    expect(listCodexSessions({ codexHome: home }).map((s) => s.id)).toEqual(['c', 'b', 'a']);
  });

  it('Claude: projects/<目录名> 下按修改时间, 第一句用户的话', () => {
    const cfg = tmp(); const repo = tmp();
    const d = path.join(cfg, 'projects', claudeProjectDirName(repo)); fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 's-1.jsonl'), [
      JSON.stringify({ type: 'summary', summary: 'x' }),
      JSON.stringify({ type: 'user', cwd: repo, message: { role: 'user', content: '修一下测试' } }),
    ].join('\n'));
    const rows = listClaudeSessions({ configDir: cfg, cwd: repo });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ agent: 'claude_code', id: 's-1', cwd: repo, title: '修一下测试' });
    expect(listClaudeSessions({ configDir: cfg, cwd: tmp() })).toEqual([]);
  });
});
