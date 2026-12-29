/**
 * mevrel relay —— 一条命令把自托管中继装到自己的 VPS 上 (D-13 / K-06)
 *
 *   mevrel relay up <user@host> [--domain relay.example.com] [-p 22] [-i ~/.ssh/key]
 *       用本机的 ssh 连上去: 没 Docker 就装 (要 root 或免密 sudo) → 传中继源码 → 生成令牌写 .env (600)
 *       → docker compose up -d --build (Caddy 自动 HTTPS) → 等 /healthz 通 → 把地址和令牌加密存到本机,
 *       桌面端「手机 → 自托管中继」就是它, 手机扫配对码时一并拿到。
 *       没给域名就用 <ip>.sslip.io (解析回这台机器的 IP, Caddy 能直接签证书)。
 *       已经装过的再跑一遍: 沿用原来的令牌 (配过的手机不用重配), 只更新代码重启。
 *   mevrel relay status          本机配的是哪台中继、通不通
 *   mevrel relay down <user@host> 停掉远端中继, 并忘掉本机的配置
 *
 *   令牌只经 ssh 的标准输入传过去, 不上命令行 (ps 看不到), 终端里只显示前 4 位。
 */

import chalk from 'chalk';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { neoxHome } from '@mevrel/kernel/platform/neoxHome.js';
/* 跟桌面端自托管中继配置同一个加密实现 (共享代码, 不走 CLI 的商业 auth 目录) */
import { encryptLocalSecret, decryptLocalSecret, isLocalSecretBlob } from '../../../desktop/src/ui/electron/services/localSecretCipher.js';
import { L } from '../i18n/index.js';
import { RELAY_FILES } from './relayBundle.generated.js';

const zh = () => L('zh', 'en') === 'zh';
const t = (z: string, e: string) => (zh() ? z : e);

export type RelayArgs = {
  action: 'up' | 'down' | 'status' | 'help';
  target?: string;
  domain?: string;
  port?: number;
  identity?: string;
};

const TARGET_RE = /^(?:[A-Za-z0-9._-]+@)?[A-Za-z0-9._-]+$/;
const DOMAIN_RE = /^(?=.{1,253}$)([A-Za-z0-9-]{1,63}\.)+[A-Za-z]{2,63}$/;

export function parseRelayArgs(argv: string[]): RelayArgs | { error: string } {
  const [action = 'help', ...rest] = argv;
  if (!['up', 'down', 'status', 'help', '--help', '-h'].includes(action)) return { error: t(`不认识的子命令「${action}」`, `Unknown subcommand "${action}"`) };
  const out: RelayArgs = { action: action.startsWith('-') ? 'help' : (action as RelayArgs['action']) };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === '--domain') out.domain = rest[++i];
    else if (a === '-p' || a === '--port') out.port = Number(rest[++i]);
    else if (a === '-i' || a === '--identity') out.identity = rest[++i];
    else if (!a.startsWith('-') && !out.target) out.target = a;
    else return { error: t(`不认识的参数「${a}」`, `Unknown option "${a}"`) };
  }
  if ((out.action === 'up' || out.action === 'down') && !out.target) return { error: t('要给出服务器, 例如 mevrel relay up root@1.2.3.4', 'Give the server, e.g. mevrel relay up root@1.2.3.4') };
  if (out.target && !TARGET_RE.test(out.target)) return { error: t('服务器写法不对 (user@host 或 ssh 配置里的别名)', 'Server must be user@host or an ssh alias') };
  if (out.domain !== undefined && !DOMAIN_RE.test(out.domain)) return { error: t('域名写法不对', 'Invalid domain') };
  if (out.port !== undefined && !(Number.isInteger(out.port) && out.port > 0 && out.port < 65536)) return { error: t('端口不对', 'Invalid port') };
  return out;
}

export const sslipDomain = (ip: string) => `${ip.trim().replace(/[.:]/g, '-')}.sslip.io`;

// Keep the original Compose project and token for existing installations.
const relayDir = [
  'RELAY_DIR="$HOME/mevrel-relay"',
  'if [ ! -e "$RELAY_DIR" ] && [ -d "$HOME/neox-relay" ]; then RELAY_DIR="$HOME/neox-relay"; fi',
];
/** 远端执行的脚本 (经 ssh 标准输入喂给 bash -s)。回报行以 NEOX_RELAY_ 开头, 本机解析后不显示。 */
export function remoteUpScript(opts: { domain?: string; token: string }): string {
  const files = RELAY_FILES.map((f, i) => {
    const tag = `MEVREL_RELAY_FILE_${i}_EOF`;
    if (f.content.includes(tag)) throw new Error(`relay bundle contains delimiter ${tag}`);
    return `cat > ${f.name} <<'${tag}'\n${f.content}${f.content.endsWith('\n') ? '' : '\n'}${tag}`;
  }).join('\n');
  return [
    'set -e',
    'umask 077',
    'SUDO=""',
    'if ! command -v docker >/dev/null 2>&1; then',
    '  echo "MEVREL_RELAY_STEP=docker"',
    '  if [ "$(id -u)" = 0 ]; then curl -fsSL https://get.docker.com | sh >/dev/null',
    '  elif sudo -n true 2>/dev/null; then curl -fsSL https://get.docker.com | sudo -n sh >/dev/null',
    '  else echo "MEVREL_RELAY_ERR=need_docker"; exit 3; fi',
    'fi',
    'if ! docker info >/dev/null 2>&1; then',
    '  if sudo -n docker info >/dev/null 2>&1; then SUDO="sudo -n"; else echo "MEVREL_RELAY_ERR=docker_perm"; exit 4; fi',
    'fi',
    'if ! $SUDO docker compose version >/dev/null 2>&1; then echo "MEVREL_RELAY_ERR=no_compose"; exit 5; fi',
    ...relayDir,
    'mkdir -p "$RELAY_DIR" && cd "$RELAY_DIR" || exit 3',
    'echo "MEVREL_RELAY_STEP=files"',
    files,
    `DOMAIN=${JSON.stringify(opts.domain ?? '')}`,
    'if [ -z "$DOMAIN" ]; then',
    '  IP=$(curl -fsS4 --max-time 8 https://api.ipify.org 2>/dev/null || hostname -I 2>/dev/null | awk \'{print $1}\')',
    '  [ -n "$IP" ] || { echo "MEVREL_RELAY_ERR=no_ip"; exit 6; }',
    '  DOMAIN="$(echo "$IP" | tr \'.:\' \'--\').sslip.io"',
    'fi',
    `TOKEN=${JSON.stringify(opts.token)}`,
    /* 装过的沿用原令牌: 配过的手机不用重配 */
    'if [ -f .env ] && grep -q "^RELAY_TOKEN=" .env; then TOKEN=$(grep "^RELAY_TOKEN=" .env | head -1 | cut -d= -f2-); echo "MEVREL_RELAY_REUSED=1"; fi',
    'printf "RELAY_DOMAIN=%s\\nRELAY_TOKEN=%s\\n" "$DOMAIN" "$TOKEN" > .env',
    'chmod 600 .env',
    'echo "MEVREL_RELAY_STEP=build"',
    '$SUDO docker compose up -d --build >/dev/null 2>&1 || { echo "MEVREL_RELAY_ERR=compose_failed"; $SUDO docker compose logs --tail 20 2>&1 | sed "s/^/  /"; exit 7; }',
    'echo "MEVREL_RELAY_DOMAIN=$DOMAIN"',
    'echo "MEVREL_RELAY_TOKEN=$TOKEN"',
    '',
  ].join('\n');
}

export const remoteDownScript = () => [
  ...relayDir,
  'cd "$RELAY_DIR" 2>/dev/null || { echo "NEOX_RELAY_ERR=not_installed"; exit 3; }',
  'SUDO=""; docker info >/dev/null 2>&1 || SUDO="sudo -n"',
  '$SUDO docker compose down >/dev/null 2>&1 && echo "MEVREL_RELAY_DOWN=1"',
  '',
].join('\n');

/** 解析远端回报行 */
export function parseReport(stdout: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of stdout.split('\n')) {
    const m = /^(?:MEVREL|NEOX)_RELAY_([A-Z]+)=(.*)$/.exec(line.trim());
    if (m) out[m[1]] = m[2];
  }
  return out;
}

const ERR_TEXT: Record<string, [string, string]> = {
  need_docker: ['这台机器没装 Docker, 当前用户也没有免密 sudo。用 root 登录再跑一次, 或先装好 Docker。', 'Docker is missing and this user has no passwordless sudo. Run again as root, or install Docker first.'],
  docker_perm: ['当前用户用不了 Docker (不在 docker 组, 也没有免密 sudo)。', 'This user cannot use Docker (not in the docker group, no passwordless sudo).'],
  no_compose: ['Docker 太旧, 没有 docker compose 插件。', 'Docker has no compose plugin; please upgrade Docker.'],
  no_ip: ['查不到这台机器的公网 IP, 用 --domain 指定一个解析到它的域名。', 'Could not find the public IP; pass --domain with a name that points to the server.'],
  compose_failed: ['中继容器没起来, 上面是最后几行日志。', 'The relay containers failed to start; the last log lines are above.'],
  not_installed: ['这台机器上没有装过中继。', 'No relay is installed on that server.'],
};

function sshArgs(a: RelayArgs): string[] {
  return [
    '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', '-o', 'StrictHostKeyChecking=accept-new',
    ...(a.port ? ['-p', String(a.port)] : []),
    ...(a.identity ? ['-i', a.identity] : []),
    a.target!, 'bash -s',
  ];
}

const STEP_TEXT: Record<string, [string, string]> = {
  docker: ['装 Docker', 'Installing Docker'],
  files: ['传中继代码', 'Uploading the relay'],
  build: ['构建并启动 (第一次要一两分钟)', 'Building and starting (a minute or two the first time)'],
};

function runRemote(a: RelayArgs, script: string): Promise<{ code: number; report: Record<string, string>; other: string }> {
  return new Promise((resolve) => {
    const p = spawn('ssh', sshArgs(a), { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    p.stdout.on('data', (d: Buffer) => {
      out += d.toString();
      /* 进度: 每到一步打一行 */
      for (const m of d.toString().matchAll(/^(?:MEVREL|NEOX)_RELAY_STEP=(\w+)$/gm)) {
        const s = STEP_TEXT[m[1]];
        if (s) process.stdout.write(chalk.dim(`  · ${t(s[0], s[1])}\n`));
      }
    });
    p.stderr.on('data', (d: Buffer) => { err += d.toString(); });
    p.on('close', (code) => {
      const other = (out.split('\n').filter((l) => l && !/^(?:MEVREL|NEOX)_RELAY_/.test(l)).join('\n') + '\n' + err).trim();
      resolve({ code: code ?? 1, report: parseReport(out), other });
    });
    p.on('error', () => resolve({ code: 127, report: {}, other: t('本机没有 ssh 命令', 'ssh is not available on this machine') }));
    p.stdin.end(script);
  });
}

/* 跟桌面端 mobile-bridge/selfHostedRelay.ts 同一个文件、同一套加密 (machine-id 派生) */
const configFile = () => neoxHome('self-hosted-relay.enc');

export function saveRelayConfig(url: string, token: string, file = configFile()): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, encryptLocalSecret(JSON.stringify({ url, token })), { mode: 0o600 });
}

export function loadRelayConfig(file = configFile()): { url: string; token: string } | null {
  try {
    const buf = fs.readFileSync(file);
    if (!isLocalSecretBlob(buf)) return null;
    const v = JSON.parse(decryptLocalSecret(buf));
    return typeof v?.url === 'string' && typeof v?.token === 'string' ? v : null;
  } catch { return null; }
}

async function healthy(url: string, waitMs: number): Promise<boolean> {
  const end = Date.now() + waitMs;
  while (Date.now() < end) {
    try {
      const r = await fetch(`${url}/healthz`, { signal: AbortSignal.timeout(5000) });
      if (r.ok) return true;
    } catch { /* 证书还没签下来 / 还在启动 */ }
    await new Promise((r) => setTimeout(r, 3000));
  }
  return false;
}

const HELP = () => t(
  `用法:
  mevrel relay up <user@host> [--domain 域名] [-p 端口] [-i 私钥]   一条命令装好自托管中继
  mevrel relay status                                              看本机配的中继通不通
  mevrel relay down <user@host>                                    停掉远端中继并忘掉本机配置`,
  `Usage:
  mevrel relay up <user@host> [--domain name] [-p port] [-i key]   install a self-hosted relay
  mevrel relay status                                              check the configured relay
  mevrel relay down <user@host>                                    stop it and forget the local config`,
);

export async function runRelayCommand(argv: string[]): Promise<number> {
  const a = parseRelayArgs(argv);
  if ('error' in a) { console.error(chalk.red(a.error)); console.error(HELP()); return 2; }
  if (a.action === 'help') { console.log(HELP()); return 0; }

  if (a.action === 'status') {
    const cfg = loadRelayConfig();
    if (!cfg) { console.log(t('没配自托管中继。装一台: mevrel relay up <user@host>', 'No self-hosted relay. Install one: mevrel relay up <user@host>')); return 0; }
    const ok = await healthy(cfg.url, 1);
    console.log(`${ok ? chalk.green('●') : chalk.red('●')} ${cfg.url}  ${chalk.dim(`${t('令牌', 'token')} ${cfg.token.slice(0, 4)}…`)}  ${ok ? t('通', 'reachable') : t('连不上', 'unreachable')}`);
    return ok ? 0 : 1;
  }

  if (a.action === 'down') {
    const r = await runRemote(a, remoteDownScript());
    if (r.report.ERR) { console.error(chalk.red(ERR_TEXT[r.report.ERR]?.[zh() ? 0 : 1] ?? r.report.ERR)); return 1; }
    if (r.code !== 0) { console.error(chalk.red(t('连不上这台服务器:', 'Could not reach the server:')), r.other.split('\n').slice(-3).join('\n')); return 1; }
    try { fs.unlinkSync(configFile()); } catch { /* 本来就没有 */ }
    console.log(chalk.green(t('中继已停, 本机配置已忘掉。', 'Relay stopped and local config removed.')));
    return 0;
  }

  console.log(t(`在 ${a.target} 上装自托管中继…`, `Installing a self-hosted relay on ${a.target}…`));
  const r = await runRemote(a, remoteUpScript({ domain: a.domain, token: randomBytes(24).toString('hex') }));
  if (r.report.ERR) {
    if (r.other) console.error(chalk.dim(r.other.split('\n').slice(-20).join('\n')));
    console.error(chalk.red(ERR_TEXT[r.report.ERR]?.[zh() ? 0 : 1] ?? r.report.ERR));
    return 1;
  }
  if (r.code !== 0 || !r.report.DOMAIN || !r.report.TOKEN) {
    console.error(chalk.red(t('连不上这台服务器, 或者没装完:', 'Could not reach the server, or the install did not finish:')));
    if (r.other) console.error(chalk.dim(r.other.split('\n').slice(-5).join('\n')));
    console.error(chalk.dim(t('先确认 ssh 能免密登录: ssh ' + a.target, 'Make sure key-based ssh works: ssh ' + a.target)));
    return 1;
  }
  const url = `https://${r.report.DOMAIN}`;
  process.stdout.write(chalk.dim(`  · ${t('等证书和健康检查', 'Waiting for the certificate and health check')}\n`));
  const ok = await healthy(url, 120_000);
  saveRelayConfig(url, r.report.TOKEN);
  if (!ok) {
    console.error(chalk.yellow(t(
      `中继装好了, 但 ${url} 两分钟内没连通: 多半是 80 / 443 端口没在防火墙 / 安全组放行。放行后跑 mevrel relay status 再看。地址和令牌已存到本机。`,
      `The relay is installed but ${url} did not answer within two minutes — usually ports 80/443 are blocked by a firewall or security group. Open them and run mevrel relay status. The address and token are saved locally.`,
    )));
    return 1;
  }
  console.log(chalk.green(`● ${url}`) + chalk.dim(`  ${t('令牌', 'token')} ${r.report.TOKEN.slice(0, 4)}…${r.report.REUSED ? t(' (沿用原来的)', ' (kept)') : ''}`));
  console.log(t('已存到本机。桌面端重启后在「手机」里就能看到, 手机扫配对码时一并拿到。', 'Saved locally. Restart the desktop app; the phone gets it when you scan the pairing code.'));
  return 0;
}
