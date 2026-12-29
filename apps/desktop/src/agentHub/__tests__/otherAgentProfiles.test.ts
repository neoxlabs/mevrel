/** 11-27 WorkBuddy / ZCode / DSH 详情页的档案: 全在临时目录造, 不碰本机真目录 */
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { agentProfile, decodeDshDir, dshProfile, kimiProfile, opencodeProfile, parseJsonc, piProfile, stripTeamPreamble, workbuddyProfile, zcodeProfile } from '../agentProfile.js';

describe('会话标题去掉 Neox 派活前言 (11-29)', () => {
  it('前言 (含换行或已压成一行) 去掉, 留任务; 不是前言的原样', () => {
    const pre = 'You are one member of a team coordinated by Neox. When done, reply with what you changed and the real results of the checks you ran (no claims you did not verify).';
    expect(stripTeamPreamble(`${pre}\n\n在仓库根目录新建 c.txt`)).toBe('在仓库根目录新建 c.txt');
    expect(stripTeamPreamble(`${pre} 新建 a.txt`)).toBe('新建 a.txt');
    expect(stripTeamPreamble('修一个 bug')).toBe('修一个 bug');
    expect(stripTeamPreamble(pre)).toBe(pre);
  });
});

describe('L-06 kimiProfile', () => {
  const mk = () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'nx-kimi-'));
    fs.writeFileSync(path.join(home, 'config.toml'), [
      'default_model = "a6-flash"', '',
      '[providers.a6]', 'type = "openai_legacy"', 'base_url = "https://a6.example/v1"', 'api_key = "sk-xxxxxxxxxxxx"', '',
      '[models.a6-flash]', 'provider = "a6"', 'model = "deepseek-v4.1-flash"', '',
    ].join('\n'));
    const sess = (wd: string, id: string, st: Record<string, unknown>, prompt?: string) => {
      const d = path.join(home, 'sessions', wd, `session_${id}`);
      fs.mkdirSync(path.join(d, 'agents', 'main'), { recursive: true });
      fs.writeFileSync(path.join(d, 'state.json'), JSON.stringify({ id: `session_${id}`, ...st }));
      if (prompt) fs.writeFileSync(path.join(d, 'agents', 'main', 'wire.jsonl'), [
        JSON.stringify({ type: 'metadata' }),
        JSON.stringify({ type: 'turn.prompt', input: [{ type: 'text', text: prompt }], origin: { kind: 'user' } }),
      ].join('\n'));
    };
    sess('wd_a_1', 'old', { cwd: '/w/a', createdAt: 1000, updatedAt: 2000 }, 'You are one member of a team. Do X.\n\nfix the login bug');
    sess('wd_b_2', 'new', { cwd: '/w/b', createdAt: 3000, updatedAt: 4000, title: '自己起的名字' });
    sess('wd_b_2', 'gone', { cwd: '/w/b', createdAt: 5000, updatedAt: 6000, archived: true });
    return home;
  };
  it('服务商 / 模型别名 / 默认模型 / 有密钥 = 已配好; 会话按更新时间, 归档的不算; 标题: state.title > 第一条 prompt (去掉团队前缀)', () => {
    const p = kimiProfile(mk(), 10_000_000);
    expect(p.identity).toMatchObject({ authKind: 'apiKey', loggedIn: 'yes' });
    expect(p.lists.find((l) => l.id === 'providers')?.items).toEqual([{ name: 'a6', detail: 'a6.example' }]);
    expect(p.lists.find((l) => l.id === 'models')?.items[0]).toEqual({ name: 'a6-flash', detail: 'deepseek-v4.1-flash @a6 · 默认' });
    expect(p.sessions.map((s) => s.id)).toEqual(['session_new', 'session_old']);
    expect(p.sessions[0].title).toBe('自己起的名字');
    expect(p.sessions[1]).toMatchObject({ title: 'fix the login bug', cwd: '/w/a', startedAt: 1000, lastAt: 2000 });
  });
  it('什么都没有: 没配服务商, 不抛', () => {
    if (process.env.KIMI_API_KEY) return;
    const p = kimiProfile(fs.mkdtempSync(path.join(os.tmpdir(), 'nx-kimi-none-')));
    expect(p.identity.loggedIn).toBe('no');
    expect(p.sessions).toEqual([]);
  });
  it('不认识的 → null', () => {
    expect(agentProfile('nope')).toBeNull();
  });
});

describe('parseJsonc', () => {
  it('去注释和尾逗号, 字符串里的 // 不动', () => {
    expect(parseJsonc('{\n // c\n "u": "https://x.y/v1", /* b */ "a": [1,],\n}')).toEqual({ u: 'https://x.y/v1', a: [1] });
    expect(parseJsonc('{ bad')).toBeUndefined();
  });
});

describe('opencodeProfile', () => {
  const hasSqlite = (() => { try { execFileSync('sqlite3', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
  it.skipIf(!hasSqlite)('配置的服务商 / 模型 (默认标出) / MCP; 会话只要顶层没归档的, 按更新时间', () => {
    const config = tmp('nx-oc-cfg-');
    const data = tmp('nx-oc-data-');
    fs.writeFileSync(path.join(config, 'opencode.jsonc'), '{\n  // 注释\n  "model": "a6/ds",\n  "provider": { "a6": { "options": { "baseURL": "https://a6.example/v1" }, "models": { "ds": {}, "k2": {} } } },\n  "mcp": { "docs": { "type": "remote", "url": "https://mcp.example/sse", "enabled": false } },\n}');
    execFileSync('sqlite3', [path.join(data, 'opencode.db'), [
      'create table session (id text, title text, directory text, time_created integer, time_updated integer, parent_id text, time_archived integer);',
      "insert into session values ('a','修登录','/w/a',1700000000000,1700000100000,null,null);",
      "insert into session values ('b','新的','/w/b',1700000200000,1700000300000,null,null);",
      "insert into session values ('c','子','/w/b',1700000400000,1700000500000,'b',null);",
      "insert into session values ('d','归档','/w/b',1700000600000,1700000700000,null,1700000800000);",
    ].join('')]);
    const p = opencodeProfile({ config, data }, 1_800_000_000_000);
    expect(p.lists.find((l) => l.id === 'providers')?.items).toEqual([{ name: 'a6', detail: 'a6.example' }]);
    expect(p.lists.find((l) => l.id === 'models')?.items).toEqual([{ name: 'a6/ds', detail: '默认' }, { name: 'a6/k2', detail: undefined }]);
    expect(p.lists.find((l) => l.id === 'mcp')?.items[0]).toMatchObject({ name: 'docs', detail: 'mcp.example', off: true });
    expect(p.sessions.map((s) => s.id)).toEqual(['b', 'a']);
    expect(p.sessions[1]).toMatchObject({ title: '修登录', cwd: '/w/a', startedAt: 1_700_000_000_000 });
    expect(p.identity.loggedIn).toBe('yes');
  });
});

describe('piProfile', () => {
  it('models.json 服务商 / 模型, settings 默认; 会话标题取第一条 user 消息 (去团队前缀)', () => {
    const home = tmp('nx-pi-');
    fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ defaultProvider: 'a6', defaultModel: 'ds' }));
    fs.writeFileSync(path.join(home, 'models.json'), JSON.stringify({ providers: { a6: { baseUrl: 'https://a6.example/v1', apiKey: 'sk-x', api: 'openai-completions', models: [{ id: 'ds' }, 'k2'] } } }));
    const g = path.join(home, 'sessions', '--w-a--');
    fs.mkdirSync(g, { recursive: true });
    fs.writeFileSync(path.join(g, '2026-11-01T00-00-00-000Z_abc.jsonl'), [
      JSON.stringify({ type: 'session', id: 'abc', timestamp: '2026-11-01T00:00:00.000Z', cwd: '/w/a' }),
      JSON.stringify({ type: 'message', message: { role: 'system', content: 'sys' } }),
      JSON.stringify({ type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'You are one member of a team. x\n\nadd tests' }] } }),
    ].join('\n'));
    const p = piProfile(home, Date.now() + 10 * 60_000);
    expect(p.identity).toMatchObject({ authKind: 'apiKey', loggedIn: 'yes', plan: '默认 a6/ds' });
    expect(p.lists.find((l) => l.id === 'models')?.items).toEqual([{ name: 'a6/ds', detail: '默认' }, { name: 'a6/k2', detail: undefined }]);
    expect(p.sessions[0]).toMatchObject({ id: 'abc', title: 'add tests', cwd: '/w/a', startedAt: Date.parse('2026-11-01T00:00:00.000Z'), running: false });
  });
});

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));

describe('decodeDshDir', () => {
  it('前后两个 - 包着, 中间 - 换回 /', () => {
    expect(decodeDshDir('--Users-me-proj--')).toBe('/Users/me/proj');
    expect(decodeDshDir('--tmp--')).toBe('/tmp');
  });
});

describe('dshProfile', () => {
  it('按会话目录修改时间倒序, 标题用工作目录名, 文件列出两个 profile', () => {
    const home = tmp('nx-dsh-');
    const a = path.join(home, 'sessions', '--Users-me-alpha--', 'session-aaa');
    const b = path.join(home, 'sessions', '--Users-me-beta--', 'session-bbb');
    fs.mkdirSync(a, { recursive: true }); fs.mkdirSync(b, { recursive: true });
    fs.utimesSync(a, new Date(1_000_000), new Date(1_000_000));
    fs.utimesSync(b, new Date(2_000_000), new Date(2_000_000));
    fs.mkdirSync(path.join(home, 'profiles', 'headless'), { recursive: true });
    fs.writeFileSync(path.join(home, 'profiles', 'headless', 'cordis.patch.yml'), '');
    const p = dshProfile(home, 10_000_000);
    expect(p.sessions.map((s) => s.id)).toEqual(['bbb', 'aaa']);
    expect(p.sessions[0]).toMatchObject({ title: 'beta', cwd: '/Users/me/beta', running: false });
    expect(p.files.map((f) => f.exists)).toEqual([true, false]);
  });
  it('没跑过: 空会话, 不抛', () => {
    expect(dshProfile(tmp('nx-dsh-empty-')).sessions).toEqual([]);
  });
});

describe('workbuddyProfile', () => {
  it('local_storage 里有 .info = 已登录; 会话按 Claude 同款目录读', () => {
    const home = tmp('nx-wb-');
    fs.mkdirSync(path.join(home, 'local_storage'), { recursive: true });
    fs.writeFileSync(path.join(home, 'local_storage', 'x.info'), '');
    const p = workbuddyProfile(home);
    expect(p.identity.loggedIn).toBe('yes');
    expect(p.agent).toBe('workbuddy');
    expect(p.sessions).toEqual([]);
  });
  it('什么都没有 = 没登录', () => {
    if (process.env.CODEBUDDY_API_KEY) return;
    expect(workbuddyProfile(tmp('nx-wb-none-')).identity.loggedIn).toBe('no');
  });
});

describe('zcodeProfile', () => {
  const hasSqlite = (() => { try { execFileSync('sqlite3', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
  it.skipIf(!hasSqlite)('从 session 表读顶层会话, 秒转毫秒, 子会话不算', () => {
    const home = tmp('nx-zc-');
    const db = path.join(home, 'cli', 'db', 'db.sqlite');
    fs.mkdirSync(path.dirname(db), { recursive: true });
    execFileSync('sqlite3', [db, [
      'create table session (id text, title text, directory text, time_created integer, time_updated integer, parent_id text);',
      "insert into session values ('s1','修登录','/w/a',1700000000,1700000100,null);",
      "insert into session values ('s2','','/w/b',1700000200,1700000300,null);",
      "insert into session values ('c1','子任务','/w/a',1700000400,1700000500,'s1');",
    ].join('')]);
    const p = zcodeProfile(home, 1_800_000_000_000);
    expect(p.sessions.map((s) => s.id)).toEqual(['s2', 's1']);
    expect(p.sessions[1]).toMatchObject({ title: '修登录', cwd: '/w/a', startedAt: 1_700_000_000_000, lastAt: 1_700_000_100_000 });
    expect(p.sessions[0].title).toBe('（没有标题）');
    expect(p.identity.loggedIn).toBe('no');
  });
});
