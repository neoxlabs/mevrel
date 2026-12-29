/**
 * neox agents / neox director —— 命令行里看本机各家编码 Agent (K-01 / K-02 / K-03)
 *
 *   neox agents                各家: 装没装 · 版本 · 每个账号的登录 / 档位 / 最近额度
 *   neox agents usage [天数]   用量: 每个账号 N 天输出 tokens · 缓存命中 · 首字 · 速度 · 按天小柱 (默认 7 天)
 *   neox director [on|off]     Director 开关 (跟桌面模型选择器顶上那个是同一个文件)
 *   都加 --json 出机器可读。只读本机文件, 不出网。
 *
 *   实现直接复用桌面端 apps/desktop/src/director 的共享层 (纯 Node, 不碰 Electron), 两边看到的是同一份数据。
 */

import { getDisplayWidth, L } from '../i18n/index.js';
import { initBgDetection, tint } from '../ink/theme.js';
import { directorOverview } from '../../../desktop/src/director/overview.js';
import { readLedger } from '../../../desktop/src/director/ledger.js';
import { summarizeByAccount } from '../../../desktop/src/director/usageSummary.js';
import { readDirectorSettings, writeDirectorSettings } from '../../../desktop/src/director/settings.js';

const NAME: Record<string, string> = { codex: 'Codex', claude: 'Claude Code', antigravity: 'Antigravity', opencode: 'OpenCode', pi: 'Pi', kimi: 'Kimi Code', cline: 'Cline', droid: 'Droid' };
const zh = () => L('zh', 'en') === 'zh';
/* 中文占两格: 按终端显示宽度补空格, 表头和数字才对得齐 */
const padE = (s: string, w: number) => s + ' '.repeat(Math.max(0, w - getDisplayWidth(s)));
const padS = (s: string, w: number) => ' '.repeat(Math.max(0, w - getDisplayWidth(s))) + s;

export function fmtTokensCli(n: number | null): string {
  if (n == null) return '—';
  if (zh()) return n >= 1e8 ? `${(n / 1e8).toFixed(1)}亿` : n >= 1e4 ? `${(n / 1e4).toFixed(1)}万` : String(Math.round(n));
  return n >= 1e9 ? `${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}K` : String(Math.round(n));
}

/** 额度条: ▰▰▰▱▱ 42% —— 填充用主题强调色 (浅陶钴蓝 / 黑玻璃银白), 80% 琥珀, 95% 红; 空槽最淡 */
export function bar(pct: number | null, width = 10): string {
  if (pct == null) return tint.faint('▱'.repeat(width));
  const p = Math.max(0, Math.min(100, pct));
  const filled = Math.round((p / 100) * width);
  const color = p >= 95 ? tint.err : p >= 80 ? tint.warn : tint.accent;
  return `${color('▰'.repeat(filled))}${tint.faint('▱'.repeat(width - filled))} ${String(Math.round(p)).padStart(3)}%`;
}

/** 按天的小柱: ▁▂▃▅▇ (强调色), 没有的那天一个淡点 */
export function spark(values: number[]): string {
  const blocks = '▁▂▃▄▅▆▇█';
  const max = Math.max(1, ...values);
  return values.map((v) => (v <= 0 ? tint.faint('·') : tint.accent(blocks[Math.min(7, Math.floor((v / max) * 7.999))]!))).join('');
}

/** 亮 / 暗终端用不同的一套 (浅陶 / 黑玻璃): 子命令不走 Ink 启动, 自己问一次终端底色 (~120ms 上限) */
async function detectBg(json: boolean): Promise<void> {
  if (json || !process.stdout.isTTY) return;
  try { await initBgDetection(); } catch { /* 问不到就按环境变量 / 默认暗底 */ }
}

async function agentsList(json: boolean): Promise<number> {
  const ov = await directorOverview();
  if (json) { console.log(JSON.stringify(ov, null, 2)); return 0; }
  for (const v of ov) {
    if (!v.install.installed && !['codex', 'claude', 'antigravity'].includes(v.vendor)) continue;
    const head = `${tint.strong(NAME[v.vendor] ?? v.vendor)} ${v.install.installed ? tint.dim(v.install.versionText ?? '') : tint.dim(L('没装', 'not installed'))}`;
    console.log(head);
    if (!v.install.installed) continue;
    for (const a of v.accounts) {
      const login = a.login.loggedIn === 'yes' ? tint.ok('●') : a.login.loggedIn === 'no' ? tint.warn('●') : tint.faint('●');
      const plan = a.plan?.label ?? a.login.plan ?? (a.login.authKind === 'apiKey' ? 'API Key' : a.login.loggedIn === 'no' ? L('没登录', 'signed out') : '');
      const rl = a.rateLimits;
      const quota = rl ? `  5h ${bar(rl.primary?.usedPercent ?? null, 8)}  ${L('周', 'wk')} ${bar(rl.secondary?.usedPercent ?? null, 8)}` : '';
      console.log(`  ${login} ${padE(a.account.id, 28)} ${padE(plan, 14)}${quota}`);
    }
  }
  return 0;
}

async function agentsUsage(days: number, json: boolean): Promise<number> {
  const now = Date.now();
  const rows = summarizeByAccount(readLedger({ since: now - days * 86_400_000, until: now }), { now, days });
  if (json) { console.log(JSON.stringify(rows, null, 2)); return 0; }
  if (!rows.length) { console.log(tint.dim(L(`最近 ${days} 天没有派过活`, `No runs in the last ${days} days`))); return 0; }
  console.log(tint.dim(`${padE(L('账号', 'account'), 30)}${padS(L('输出', 'out'), 8)}${padS(L('缓存', 'cache'), 8)}${padS(L('首字', 'ttft'), 8)}${padS('tok/s', 7)}  ${L(`${days} 天`, `${days}d`)}`));
  for (const r of rows) {
    const t = r.totals;
    const cache = t.cacheHitRate == null ? '—' : `${Math.round(t.cacheHitRate * 100)}%`;
    const ttft = t.ttftMedianMs == null ? '—' : t.ttftMedianMs >= 1000 ? `${(t.ttftMedianMs / 1000).toFixed(1)}s` : `${Math.round(t.ttftMedianMs)}ms`;
    const tps = t.decodeMedian == null ? '—' : String(Math.round(t.decodeMedian));
    console.log(`${padE(r.accountId, 30)}${padS(fmtTokensCli(t.output), 8)}${padS(cache, 8)}${padS(ttft, 8)}${padS(tps, 7)}  ${spark(r.daily.map((d) => d.output))}`);
  }
  return 0;
}

export async function handleAgentsCommand(args: string[]): Promise<number> {
  const json = args.includes('--json');
  const rest = args.filter((a) => a !== '--json');
  if (rest[0] === '--help' || rest[0] === '-h') {
    console.log(L('用法: neox agents [usage [天数]] [--json]', 'Usage: neox agents [usage [days]] [--json]'));
    return 0;
  }
  await detectBg(json);
  if (rest[0] === 'usage') {
    const d = Number(rest[1] ?? 7);
    return agentsUsage(Number.isFinite(d) && d > 0 && d <= 90 ? Math.floor(d) : 7, json);
  }
  return agentsList(json);
}

export async function handleDirectorCommand(args: string[]): Promise<number> {
  const sub = args[0];
  if (sub === 'on' || sub === 'off') {
    const s = writeDirectorSettings({ enabled: sub === 'on' });
    console.log(s.enabled ? L('Director 已打开: 大活会先排阵容再派给各家', 'Director on: big tasks get a lineup first') : L('Director 已关', 'Director off'));
    return 0;
  }
  if (sub && sub !== 'status') {
    console.log(L('用法: neox director [on|off|status]', 'Usage: neox director [on|off|status]'));
    return 1;
  }
  await detectBg(false);
  const s = readDirectorSettings();
  console.log(`Director ${s.enabled ? tint.ok(L('开', 'on')) : tint.dim(L('关', 'off'))}`);
  /* 9.7 调度页的规则一行 + 默认分工 (改在桌面 Agent Hub → 调度) */
  const confirm = { always: L('每次问', 'always ask'), big: L('大任务问', 'ask if big'), never: L('直接开工', 'just go') }[s.confirm];
  const spread = { less: L('少派', 'less'), balanced: L('平衡', 'balanced'), more: L('多派', 'more') }[s.spread];
  console.log(tint.dim([
    `${L('开工前', 'before start')} ${confirm}`, `${L('派活', 'spread')} ${spread}`,
    s.review ? L(`换家审查 ${s.reviewRounds} 轮`, `review ×${s.reviewRounds}`) : L('不审查', 'no review'),
    L(`额度剩不到 ${s.quotaFloor}% 不派`, `skip under ${s.quotaFloor}% left`),
    L(`连败 ${s.failSwitch} 次换人`, `hand off after ${s.failSwitch} fails`),
    s.merge === 'ask' ? L('合并先问', 'ask before merge') : L('按依赖自动合并', 'auto merge'),
    s.maxParallel ? L(`同时最多 ${s.maxParallel} 家`, `max ${s.maxParallel} at once`) : L('并发不限', 'no parallel cap'),
  ].join(' · ')));
  const roles = Object.entries(s.roles);
  if (roles.length) console.log(tint.dim(`${L('分工', 'roles')}: ${roles.map(([r, a]) => `${r} → ${a}`).join(', ')}`));
  return agentsList(false);
}
