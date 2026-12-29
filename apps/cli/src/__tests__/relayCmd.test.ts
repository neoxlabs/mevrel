import { describe, it, expect } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { parseRelayArgs, parseReport, remoteUpScript, remoteDownScript, sslipDomain } from '../commands/relay-cmd.js';
import { RELAY_BUNDLE_HASH, RELAY_FILES } from '../commands/relayBundle.generated.js';

const repoRoot = path.resolve(__dirname, '../../../..');

/** 假的 docker / curl: 远端脚本在本机临时 HOME 里跑一遍 */
function sandbox(opts: { docker?: boolean } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'nx-relay-'));
  const bin = path.join(home, 'bin');
  fs.mkdirSync(bin);
  const log = path.join(home, 'docker.log');
  if (opts.docker !== false) {
    fs.writeFileSync(path.join(bin, 'docker'), `#!/bin/sh\necho "$@" >> "${log}"\nexit 0\n`, { mode: 0o755 });
  }
  fs.writeFileSync(path.join(bin, 'curl'), '#!/bin/sh\necho 1.2.3.4\n', { mode: 0o755 });
  /* 没有 docker 时也别让脚本真去 sudo */
  fs.writeFileSync(path.join(bin, 'sudo'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'id'), '#!/bin/sh\necho 1000\n', { mode: 0o755 });
  const run = (script: string) => spawnSync('/bin/bash', ['-s'], {
    input: script, encoding: 'utf8',
    env: { HOME: home, PATH: opts.docker === false ? bin : `${bin}:/usr/bin:/bin` },
  });
  return { home, log, run };
}

describe('mevrel relay 参数', () => {
  it('up 要服务器; 认 --domain / -p / -i', () => {
    expect(parseRelayArgs(['up'])).toHaveProperty('error');
    expect(parseRelayArgs(['up', 'root@1.2.3.4', '--domain', 'relay.example.com', '-p', '2222', '-i', '/k'])).toEqual({ action: 'up', target: 'root@1.2.3.4', domain: 'relay.example.com', port: 2222, identity: '/k' });
    expect(parseRelayArgs(['status'])).toEqual({ action: 'status' });
    expect(parseRelayArgs([])).toEqual({ action: 'help' });
  });
  it('拒绝能拼进 shell 的服务器名 / 域名 / 端口', () => {
    expect(parseRelayArgs(['up', 'root@x;rm -rf /'])).toHaveProperty('error');
    expect(parseRelayArgs(['up', '-oProxyCommand=sh'])).toHaveProperty('error');
    expect(parseRelayArgs(['up', 'h', '--domain', 'a"b.com'])).toHaveProperty('error');
    expect(parseRelayArgs(['up', 'h', '-p', '99999'])).toHaveProperty('error');
  });
  it('sslip 域名', () => {
    expect(sslipDomain('1.2.3.4')).toBe('1-2-3-4.sslip.io');
  });
});

describe('远端脚本 (本机沙箱里真跑)', () => {
  it('写好中继代码和 600 的 .env, 起 compose, 报回域名和令牌; 没给域名用 sslip', () => {
    const s = sandbox();
    const r = s.run(remoteUpScript({ token: 'a'.repeat(48) }));
    expect(r.status).toBe(0);
    const rep = parseReport(r.stdout);
    expect(rep.DOMAIN).toBe('1-2-3-4.sslip.io');
    expect(rep.TOKEN).toBe('a'.repeat(48));
    const dir = path.join(s.home, 'mevrel-relay');
    for (const f of RELAY_FILES) expect(fs.readFileSync(path.join(dir, f.name), 'utf8')).toBe(f.content.endsWith('\n') ? f.content : `${f.content}\n`);
    const env = path.join(dir, '.env');
    expect(fs.readFileSync(env, 'utf8')).toBe(`RELAY_DOMAIN=1-2-3-4.sslip.io\nRELAY_TOKEN=${'a'.repeat(48)}\n`);
    expect(fs.statSync(env).mode & 0o777).toBe(0o600);
    expect(fs.readFileSync(s.log, 'utf8')).toContain('compose up -d --build');
  });
  it('再跑一遍沿用原来的令牌 (配过的手机不用重配); 给了域名就用给的', () => {
    const s = sandbox();
    s.run(remoteUpScript({ token: 'a'.repeat(48) }));
    const r = s.run(remoteUpScript({ token: 'b'.repeat(48), domain: 'relay.example.com' }));
    const rep = parseReport(r.stdout);
    expect(rep.TOKEN).toBe('a'.repeat(48));
    expect(rep.REUSED).toBe('1');
    expect(rep.DOMAIN).toBe('relay.example.com');
  });
  it('没 Docker 又不是 root、没有免密 sudo: 报 need_docker, 不乱装', () => {
    // Use the stub identity even on root runners.
    const s = sandbox({ docker: false });
    const r = s.run(remoteUpScript({ token: 'a'.repeat(48) }));
    expect(r.status).not.toBe(0);
    expect(parseReport(r.stdout).ERR).toBe('need_docker');
    expect(fs.existsSync(path.join(s.home, 'mevrel-relay'))).toBe(false);
  });
  it('keeps the old Compose directory and token when updating an existing relay', () => {
    const s = sandbox();
    const dir = path.join(s.home, 'neox-relay');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, '.env'), 'RELAY_TOKEN=old-pairing\n');
    const reply = s.run(remoteUpScript({ token: 'b'.repeat(48), domain: 'relay.example.com' }));
    expect(reply.status).toBe(0);
    expect(parseReport(reply.stdout).TOKEN).toBe('old-pairing');
    expect(fs.existsSync(path.join(s.home, 'mevrel-relay'))).toBe(false);
    expect(parseReport(s.run(remoteDownScript()).stdout).DOWN).toBe('1');
    expect(parseReport('NEOX_RELAY_DOWN=1').DOWN).toBe('1');
  });
  it('down: 没装过给 not_installed; 装过就 compose down', () => {
    const s = sandbox();
    expect(parseReport(s.run(remoteDownScript()).stdout).ERR).toBe('not_installed');
    s.run(remoteUpScript({ token: 'a'.repeat(48) }));
    expect(parseReport(s.run(remoteDownScript()).stdout).DOWN).toBe('1');
  });
});

describe('烘进 CLI 的中继代码跟 cloud/relay 一致', () => {
  it('改了 cloud/relay 要重跑 node scripts/bake-relay-bundle.mjs', () => {
    const dir = path.join(repoRoot, 'cloud/relay');
    const files = fs.readdirSync(dir)
      .filter((f) => (f.endsWith('.go') && !f.endsWith('_test.go')) || ['go.mod', 'go.sum', 'Dockerfile', 'docker-compose.yml'].includes(f))
      .sort()
      .map((name) => ({ name, content: fs.readFileSync(path.join(dir, name), 'utf8') }));
    const hash = createHash('sha256').update(files.map((f) => `${f.name}\0${f.content}`).join('\0')).digest('hex').slice(0, 16);
    expect(hash).toBe(RELAY_BUNDLE_HASH);
  });
  it('bash 能解析整段脚本', () => {
    expect(() => execFileSync('bash', ['-n'], { input: remoteUpScript({ token: 'x'.repeat(48) }) })).not.toThrow();
  });
});
