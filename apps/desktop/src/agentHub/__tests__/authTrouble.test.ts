/** D-10 登录失效: 最近会话尾巴里的鉴权报错 (报错后又正常了不算) */
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { accountAuthTrouble } from '../agentProfile.js';

function codexHome(lines: string[]): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'nx-auth-'));
  const t = new Date();
  const dir = path.join(home, 'sessions', String(t.getFullYear()), String(t.getMonth() + 1).padStart(2, '0'), String(t.getDate()).padStart(2, '0'));
  fs.mkdirSync(dir, { recursive: true });
  const id = '01a1fcfa-6951-7de1-a959-6271e25b8bed';
  fs.writeFileSync(path.join(dir, `rollout-2026-11-26T10-00-00-${id}.jsonl`), [JSON.stringify({ type: 'session_meta', payload: { id, cwd: '/x' } }), ...lines].join('\n'));
  return home;
}

describe('accountAuthTrouble', () => {
  it('Codex 最近会话里 401 → 返回原文', () => {
    const home = codexHome([JSON.stringify({ type: 'event_msg', payload: { type: 'error', message: 'unexpected status 401 Unauthorized' } })]);
    expect(accountAuthTrouble('codex', home)).toBe('401 Unauthorized');
  });
  it('报错之后又有 token_count (正常回复) → 已恢复, 不报', () => {
    const home = codexHome([
      JSON.stringify({ type: 'event_msg', payload: { type: 'error', message: '401 Unauthorized' } }),
      JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', info: {} } }),
    ]);
    expect(accountAuthTrouble('codex', home)).toBeNull();
  });
  it('没会话 / 不认识的家 → null', () => {
    expect(accountAuthTrouble('codex', fs.mkdtempSync(path.join(os.tmpdir(), 'nx-auth-')))).toBeNull();
    expect(accountAuthTrouble('pi', '/nope')).toBeNull();
  });
});
