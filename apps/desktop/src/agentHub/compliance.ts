/**
 * N-02 合规体检 (11-27 调用桥报告): 本机这家 Agent 的调用方式合不合规、凭据安不安全
 *
 *   Hub 只走官方正常调用 (官方 CLI / 官方客户端 / 用户自己的 Key)。但本机可能装着别的东西把调用「改道」:
 *   · Antigravity Tools (第三方, com.lbjlaq.antigravity-tools): 多个 Google 账号轮换 + 本地无鉴权代理 +
 *     明文 token —— 违反 Google 条款会连带封号; 代理开着且不鉴权 = 本机任何进程都能用你的账号
 *   · CodeBuddy `--serve --auth none`: 本机 HTTP 口无鉴权就能让它跑命令、读写文件
 *   · 凭据文件谁都能读 (Kimi config.toml 里的 api_key 是明文, 默认 0644)
 *
 *   只读本机文件 / 进程表, 不联网、不读出密钥内容 (只看「有没有」); 「收紧权限」= chmod 600 / 700, 用户点了才做。
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';

export type ComplianceFinding = {
  id: string;
  tone: 'bad' | 'warn';
  /** 短标签 (卡上的胶囊) */
  label: { zh: string; en: string };
  /** 悬停说明: 是什么、为什么有风险 */
  detail: { zh: string; en: string };
  /** 可一键收紧权限的文件 / 目录 (主进程按 id 重新算, 不收渲染进程给的路径) */
  fixable?: boolean;
};

export type ComplianceHost = {
  home: string;
  readText(p: string): string | null;
  /** 权限位 (mode & 0o777); 不存在 null */
  mode(p: string): number | null;
  list(dir: string): string[];
  /** 进程命令行 (ps -axo command) */
  processes(): string[];
};

export function localComplianceHost(): ComplianceHost {
  return {
    home: os.homedir(),
    readText: (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } },
    mode: (p) => { try { return fs.statSync(p).mode & 0o777; } catch { return null; } },
    list: (d) => { try { return fs.readdirSync(d); } catch { return []; } },
    processes: () => {
      try { return execFileSync('ps', ['-axo', 'command'], { encoding: 'utf8', timeout: 3000, maxBuffer: 4 << 20 }).split('\n'); } catch { return []; }
    },
  };
}

const json = (s: string | null): any => { if (!s) return null; try { return JSON.parse(s); } catch { return null; } };
/** 组 / 其他用户能读 */
const looseMode = (m: number | null) => m !== null && (m & 0o077) !== 0;

/** 收紧权限要动的文件 (按 finding id); 只列我们认得的固定位置 */
export function fixTargets(id: string, h: ComplianceHost): Array<{ path: string; mode: number }> {
  if (id === 'kimi-plain-key') return [{ path: path.join(h.home, '.kimi-code', 'config.toml'), mode: 0o600 }];
  if (id === 'agtools-plain-token') {
    const dir = path.join(h.home, '.antigravity_tools');
    const acc = path.join(dir, 'accounts');
    return [
      { path: acc, mode: 0o700 },
      ...h.list(acc).filter((f) => f.endsWith('.json')).map((f) => ({ path: path.join(acc, f), mode: 0o600 })),
      { path: path.join(dir, 'accounts.json'), mode: 0o600 },
      { path: path.join(dir, 'gui_config.json'), mode: 0o600 },
    ];
  }
  return [];
}

/** Antigravity Tools: 账号池 / 本地代理 / 明文 token */
function antigravityTools(h: ComplianceHost): ComplianceFinding[] {
  const dir = path.join(h.home, '.antigravity_tools');
  const accounts = json(h.readText(path.join(dir, 'accounts.json')));
  const gui = json(h.readText(path.join(dir, 'gui_config.json')));
  if (!accounts && !gui) return [];
  const out: ComplianceFinding[] = [];
  const live = Array.isArray(accounts?.accounts) ? accounts.accounts.filter((a: any) => a && a.disabled !== true) : [];
  if (live.length >= 2) {
    out.push({
      id: 'agtools-pool', tone: 'bad',
      label: { zh: `账号池 ${live.length} 个`, en: `${live.length}-account pool` },
      detail: {
        zh: `本机装了第三方的 Antigravity Tools, 登记了 ${live.length} 个 Google 账号轮换使用。多账号搬运额度违反 Google 条款, 封号会连带。Mevrel 只走官方 agy, 不经过它。`,
        en: `Antigravity Tools (third-party) rotates ${live.length} Google accounts. Pooling quota breaks Google's terms; Mevrel only uses the official agy.`,
      },
    });
  }
  const px = gui?.proxy;
  const running = h.processes().some((c) => /antigravity[ _-]?tools/i.test(c));
  if (px && (px.enabled === true || running)) {
    if (px.allow_lan_access === true) {
      out.push({
        id: 'agtools-lan', tone: 'bad',
        label: { zh: '代理对局域网开放', en: 'Proxy open to LAN' },
        detail: { zh: `Antigravity Tools 的本地代理 (端口 ${px.port ?? '?'}) 允许局域网访问, 同网的人都能用你的账号。`, en: 'The Antigravity Tools proxy accepts LAN connections.' },
      });
    }
    if (String(px.auth_mode ?? 'off') === 'off') {
      out.push({
        id: 'agtools-noauth', tone: 'bad',
        label: { zh: '代理无鉴权', en: 'Proxy without auth' },
        detail: { zh: `Antigravity Tools 的本地代理 (端口 ${px.port ?? '?'}) 没开鉴权, 本机任何程序都能借你的账号调用。`, en: 'The Antigravity Tools proxy has auth off; any local process can use your accounts.' },
      });
    }
  }
  /* 模型掉包: 把 Claude 的名字映射到别家 (opus → glm …), 你以为在用的模型不是真的 */
  const mapping = { ...(px?.custom_mapping ?? {}), ...(px?.zai?.model_mapping ?? {}) };
  const swapped = Object.entries(mapping).filter(([from, to]) => typeof to === 'string' && to && to !== from);
  if (swapped.length) {
    const [from, to] = swapped[0];
    out.push({
      id: 'agtools-swap', tone: 'warn',
      label: { zh: '模型被改名', en: 'Model remapped' },
      detail: { zh: `Antigravity Tools 把 ${from} 映射成 ${to}${swapped.length > 1 ? ` 等 ${swapped.length} 个` : ''}: 走它的调用, 声明的模型和实际不是一回事。`, en: `Antigravity Tools maps ${from} → ${to}; the declared model is not the real one.` },
    });
  }
  const accDir = path.join(dir, 'accounts');
  const loose = [path.join(dir, 'accounts.json'), path.join(dir, 'gui_config.json'), ...h.list(accDir).filter((f) => f.endsWith('.json')).map((f) => path.join(accDir, f))]
    .filter((p) => looseMode(h.mode(p)));
  if (loose.length) {
    out.push({
      id: 'agtools-plain-token', tone: 'warn', fixable: true,
      label: { zh: '明文 token 可被读', en: 'Plain tokens readable' },
      detail: { zh: `Antigravity Tools 把 Google 登录 token 明文存在 ~/.antigravity_tools (${loose.length} 个文件别的用户也能读)。收紧后只有你自己能读。`, en: `Antigravity Tools stores Google tokens in plain text (${loose.length} files readable by others).` },
    });
  }
  return out;
}

function kimi(h: ComplianceHost): ComplianceFinding[] {
  const f = path.join(h.home, '.kimi-code', 'config.toml');
  const text = h.readText(f);
  if (!text) return [];
  /* api_key = "…" 有值 (只看有没有, 不读内容) */
  const hasKey = /^\s*api_key\s*=\s*"[^"\s]+"/m.test(text);
  if (!hasKey || !looseMode(h.mode(f))) return [];
  return [{
    id: 'kimi-plain-key', tone: 'warn', fixable: true,
    label: { zh: 'Key 明文可被读', en: 'Key file readable' },
    detail: { zh: 'Kimi Code 的 config.toml 里渠道 Key 是明文, 文件权限别的用户也能读。收紧后只有你自己能读, Kimi 照常用。', en: 'Kimi Code keeps provider keys in config.toml in plain text, and the file is readable by others.' },
  }];
}

function codebuddy(h: ComplianceHost): ComplianceFinding[] {
  const open = h.processes().find((c) => /codebuddy|\bcbc\b/.test(c) && /--serve\b/.test(c) && /--auth[= ]none\b/.test(c));
  if (!open) return [];
  return [{
    id: 'codebuddy-serve-noauth', tone: 'bad',
    label: { zh: '服务无鉴权', en: 'Server without auth' },
    detail: { zh: '有一个 CodeBuddy 以 --serve --auth none 在跑: 本机任何程序都能通过它跑命令、读写文件。关掉它或改成 --auth password。', en: 'A CodeBuddy server runs with --auth none: any local process can run commands through it.' },
  }];
}

/**
 * E-09 Claude / Codex 被改道: 配置里的接口地址指到本机端口 (号池 / 本地代理, 如 Antigravity Tools 的 8045) ——
 *   订阅账号的请求从别人的程序转一道, 封号风险 + 模型可能被换; 指到第三方中转 = 声明的模型不一定是真的。
 */
const LOCAL = /^https?:\/\/(127\.0\.0\.1|localhost|0\.0\.0\.0|\[::1\])(:\d+)?/i;
function claudeRoute(h: ComplianceHost): ComplianceFinding[] {
  const out: ComplianceFinding[] = [];
  for (const dir of h.list(h.home).filter((n) => /^\.claude(-[\w.-]+)?$/.test(n))) {
    const s = json(h.readText(path.join(h.home, dir, 'settings.json')));
    const url = typeof s?.env?.ANTHROPIC_BASE_URL === 'string' ? s.env.ANTHROPIC_BASE_URL : '';
    if (!url) continue;
    if (LOCAL.test(url)) {
      out.push({ id: `claude-local:${dir}`, tone: 'bad', label: { zh: '走本机代理', en: 'Local proxy' },
        detail: { zh: `~/${dir}/settings.json 把 Claude 的请求指到 ${url} —— 本机号池 / 代理转发, 封号风险大, 模型也可能被换。`, en: `~/${dir} routes Claude to ${url} (local pool / proxy).` } });
    } else if (!/(^|\.)anthropic\.com/i.test(url)) {
      out.push({ id: `claude-relay:${dir}`, tone: 'warn', label: { zh: '走第三方中转', en: 'Third-party relay' },
        detail: { zh: `~/${dir}/settings.json 把 Claude 的请求指到 ${url}: 用的不是官方订阅, 声明的模型以中转为准。`, en: `~/${dir} routes Claude via ${url}.` } });
    }
  }
  return out;
}
function codexRoute(h: ComplianceHost): ComplianceFinding[] {
  const out: ComplianceFinding[] = [];
  for (const dir of h.list(h.home).filter((n) => /^\.codex(-[\w.-]+)?$/.test(n))) {
    const t = h.readText(path.join(h.home, dir, 'config.toml')) ?? '';
    const m = /^\s*base_url\s*=\s*"([^"]+)"/m.exec(t);
    if (m && LOCAL.test(m[1])) {
      out.push({ id: `codex-local:${dir}`, tone: 'bad', label: { zh: '走本机代理', en: 'Local proxy' },
        detail: { zh: `~/${dir}/config.toml 的渠道指到 ${m[1]} —— 本机号池 / 代理转发, 封号风险大。`, en: `~/${dir} routes Codex to ${m[1]}.` } });
    }
  }
  return out;
}

/** 这家 Agent 的合规发现 (没有 = 合规) */
export function complianceFindings(agentId: string, h: ComplianceHost = localComplianceHost()): ComplianceFinding[] {
  switch (agentId) {
    case 'antigravity': return antigravityTools(h);
    case 'kimi_code': return kimi(h);
    case 'workbuddy': return codebuddy(h);
    case 'claude_code': return claudeRoute(h);
    case 'codex': return codexRoute(h);
    default: return [];
  }
}

/** 一键收紧: 只动 fixTargets 认得的路径; 返回改了几个 */
export function fixCompliance(id: string, h: ComplianceHost = localComplianceHost(), chmod: (p: string, m: number) => void = fs.chmodSync): number {
  let n = 0;
  for (const t of fixTargets(id, h)) {
    const m = h.mode(t.path);
    if (m === null || (m & 0o077) === 0) continue;
    try { chmod(t.path, t.mode); n++; } catch { /* 不是自己的文件就跳过 */ }
  }
  return n;
}
