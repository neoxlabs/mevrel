/** Agent 控制台的那一行命令: exec (Agent 退出 = 终端结束) · 账号目录一律显式 · 会话 id 只认安全字符 · 代理密码不明文 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as fs from 'node:fs';

const hub: Record<string, Record<string, unknown>> = {};
vi.mock('../settings.js', () => ({ hubAgentSettings: (id: string) => hub[id] ?? {} }));
/* 不往真 ~/.neox 写钩子 */
vi.mock('../../plugins/externalAgent/zcodeShim.js', () => ({ ensureZcodeShim: () => 'file:///shim/register.mjs' }));

const { consoleCommand, zcodeCommand } = await import('../consoleCommand.js');

describe.skipIf(process.platform === 'win32')('consoleCommand', () => {
  beforeEach(() => { for (const k of Object.keys(hub)) delete hub[k]; });
  it('Codex: exec env CODEX_HOME=… codex; 继续 = resume --last; 别的目录先 cd', () => {
    const r = consoleCommand('codex', { configDir: '/x/.codex-a6', action: 'continue', cwd: '/tmp' });
    if (!r.ok) return; // 本机没装 codex 的环境跳过
    expect(r.command).toMatch(/^cd \/(private\/)?tmp && exec env CODEX_HOME=\/x\/\.codex-a6 \S*codex resume --last$/);
  });
  it('会话 id 带怪字符就不带上 (防注入)', () => {
    const r = consoleCommand('codex', { configDir: '/x/.codex', action: 'resume', sessionId: 'abc; rm -rf ~' });
    if (!r.ok) return;
    expect(r.command).not.toContain('rm');
    expect(r.command).toMatch(/codex resume$/);
  });
  it('不认识的家报错', () => {
    expect(consoleCommand('not_an_agent', {}).ok).toBe(false);
  });
  it('L-07 ZCode: 用 App 里的 zcode.cjs (node 跑) + 服务商清单环境变量; 登录 = login zai; 恢复 = --resume; 没装 App → null', () => {
    const cjs = '/Users/u/Applications/ZCode.app/Contents/Resources/glm/zcode.cjs';
    /* 钩子写不出: 照原样 node 跑 */
    expect(zcodeCommand('/Users/u', (p) => p === cjs, () => null)).toEqual({
      command: `node ${cjs}`,
      env: ['ZCODE_BUILTIN_PROVIDER_CONFIG_FILE=/Users/u/Applications/ZCode.app/Contents/Resources/config/provider/zcode-builtin.json'],
    });
    /* 11-27 挂钥匙串钩子 */
    expect(zcodeCommand('/Users/u', (p) => p === cjs, () => 'file:///h/register.mjs')?.command).toBe(`node --import file:///h/register.mjs ${cjs}`);
    expect(zcodeCommand('/Users/u', () => false)).toBeNull();
    /* 本机装了 ZCode 才看整条命令 (钩子 mock 掉, 不写真目录) */
    const r = consoleCommand('zcode', { action: 'login' });
    if (!r.ok) return;
    /* 11-27 国内 / 海外两个登录 */
    expect((consoleCommand('zcode', { action: 'login', region: 'cn' }) as { command: string }).command).toMatch(/^exec env ZCODE_BUILTIN_PROVIDER_CONFIG_FILE=\S+zcode-builtin\.json node --import file:\/\/\/shim\/register\.mjs \S+zcode\.cjs login bigmodel$/);
    expect((consoleCommand('zcode', { action: 'login', region: 'global' }) as { command: string }).command).toMatch(/zcode\.cjs login zai$/);
    expect(consoleCommand('zcode', { action: 'resume', sessionId: 'sess_abc123' })).toMatchObject({ ok: true });
    expect((consoleCommand('zcode', { action: 'resume', sessionId: 'sess_abc123' }) as { command: string }).command).toMatch(/zcode\.cjs --resume sess_abc123$/);
  });
  it('L-08 WorkBuddy: codebuddy, 继续 --continue / 恢复 --resume', () => {
    expect(consoleCommand('workbuddy', { action: 'continue' })).toMatchObject({ ok: true, command: 'exec codebuddy --continue' });
    expect(consoleCommand('workbuddy', { action: 'resume', sessionId: 'abcd-1234' })).toMatchObject({ command: 'exec codebuddy --resume abcd-1234' });
  });
  it('11-27 退出登录: 各家自己的退出命令, 不带模型; 命令行退不了的报错 (去客户端)', () => {
    expect(consoleCommand('opencode', { action: 'logout', model: 'a6/x' })).toMatchObject({ ok: true, command: 'exec opencode auth logout' });
    expect(consoleCommand('pi', { action: 'logout' })).toMatchObject({ ok: true, command: 'exec pi auth logout' });
    expect(consoleCommand('workbuddy', { action: 'logout' }).ok).toBe(false);
    expect(consoleCommand('deepseek_harness', { action: 'logout' }).ok).toBe(false);
    expect(consoleCommand('kimi_code', { action: 'logout' }).ok).toBe(false);
    const c = consoleCommand('codex', { configDir: '/x/.codex-a6', action: 'logout', model: 'gpt-x', effort: 'high' });
    if (c.ok) expect(c.command).toMatch(/^exec env CODEX_HOME=\/x\/\.codex-a6 \S*codex logout$/);
    const z = consoleCommand('zcode', { action: 'logout' });
    if (z.ok) expect(z.command).toMatch(/zcode\.cjs logout$/);
  });
  it('C-10 OpenCode / DSH: 各自的继续 / 恢复写法', () => {
    expect(consoleCommand('opencode', { action: 'continue' })).toMatchObject({ ok: true, command: 'exec opencode --continue' });
    expect(consoleCommand('opencode', { action: 'resume', sessionId: 'ses_abc123' })).toMatchObject({ command: 'exec opencode --session ses_abc123' });
    expect(consoleCommand('deepseek_harness', { action: 'resume', sessionId: 'abcd-1234' })).toMatchObject({ command: 'exec dsh --profile tui --resume abcd-1234' });
  });
  it('C-03 代理: 无账号密码走 env; 有账号密码写临时文件, 命令里看不到密码', () => {
    hub.opencode = { proxyMode: 'custom', proxyUrl: 'http://127.0.0.1:7890' };
    expect(consoleCommand('opencode', {})).toMatchObject({ command: "exec env HTTPS_PROXY=http://127.0.0.1:7890 HTTP_PROXY=http://127.0.0.1:7890 ALL_PROXY=http://127.0.0.1:7890 opencode" });
    hub.opencode = { proxyMode: 'custom', proxyUrl: 'socks5://me:s3cret@10.0.0.1:1080' };
    const r = consoleCommand('opencode', {});
    expect(r.ok && r.command).not.toContain('s3cret');
    const file = /^\. (\S+) && rm -f \1 && exec opencode$/.exec(r.ok ? r.command : '')?.[1];
    expect(file).toBeTruthy();
    expect(fs.readFileSync(file!, 'utf8')).toContain("export HTTPS_PROXY='socks5://me:s3cret@10.0.0.1:1080'");
    expect(fs.statSync(file!).mode & 0o777).toBe(0o600);
    fs.unlinkSync(file!);
    hub.opencode = { proxyMode: 'direct' };
    expect(consoleCommand('opencode', {})).toMatchObject({ command: expect.stringMatching(/^exec env -u all_proxy .* -u HTTPS_PROXY opencode$/) });
  });
});
