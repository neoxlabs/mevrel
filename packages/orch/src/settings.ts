/**
 * Orch 设置 (~/.neox/orch/settings.json): 新任务默认交给谁、Codex 走哪个服务商、外部 Agent 的权限档。
 * 主进程 (设置页改) 和 Agent 线程 (跑一轮时读) 是两个线程, 读的时候按 mtime 刷新。
 */
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import type { AgentId } from './types.js';

/** 只读 / 每步都问 (弹 Neox 审批卡) / 改文件不问 (命令照问) / 完全放开 */
export type OrchPermission = 'readonly' | 'ask' | 'auto' | 'full';

export interface OrchSettings {
  /** 新建任务默认交给谁 (菜单里排第一、回车直接选它) */
  defaultAgent: AgentId;
  /** Codex 服务商 (config.toml 里 [model_providers.<名字>]); 空 = 跟 Codex 自己的配置走 */
  codexProvider?: string;
  /** Codex 的权限: 只读 / 每步都问 / 工作区里可写 (默认, 有沙箱) / 完全放开 */
  permission: OrchPermission;
  /** Claude Code 的权限 (没有沙箱, 单独一档): 默认完全放开 —— 用户 11-30 定 */
  claudePermission: OrchPermission;
  /** 跳过启动慢的 MCP: Codex 起来时每个 MCP 最多等几秒, 连不上就先不带它 (默认关, Codex 自己的超时可能是几十秒) */
  fastMcp?: boolean;
}

/** fastMcp 打开时每个 MCP 的启动等待上限 */
export const FAST_MCP_TIMEOUT_SEC = 3;

export const DEFAULT_SETTINGS: OrchSettings = { defaultAgent: 'codex', permission: 'auto', claudePermission: 'full' };

/** 这一家用哪一档 */
export function permissionFor(s: OrchSettings, agent: string): OrchPermission {
  return agent === 'claude_code' ? (s.claudePermission ?? 'full') : (s.permission ?? 'auto');
}

export function createSettingsStore(file: string) {
  let mtime = -2;
  let cur: OrchSettings = { ...DEFAULT_SETTINGS };
  const load = () => {
    let m = -1;
    try { m = statSync(file).mtimeMs; } catch { /* 没文件 */ }
    if (m === mtime) return;
    mtime = m;
    cur = { ...DEFAULT_SETTINGS };
    if (m < 0) return;
    try { cur = { ...DEFAULT_SETTINGS, ...JSON.parse(readFileSync(file, 'utf8')) }; } catch { /* 坏文件当默认 */ }
  };
  return {
    get(): OrchSettings { load(); return cur; },
    patch(p: Partial<OrchSettings>): OrchSettings {
      load();
      cur = { ...cur, ...p };
      for (const k of Object.keys(cur) as Array<keyof OrchSettings>) if (cur[k] === null || cur[k] === '') delete cur[k];
      mkdirSync(dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(cur, null, 2));
      renameSync(tmp, file);
      try { mtime = statSync(file).mtimeMs; } catch { /* ignore */ }
      return cur;
    },
  };
}
export type SettingsStore = ReturnType<typeof createSettingsStore>;

/** config.toml 里登记的 Codex 服务商名字 + 当前默认用哪个 (不解析整份 toml, 只认段名和顶层 model_provider) */
export function listCodexProviders(): { providers: string[]; current: string | null } {
  const file = join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'config.toml');
  let text = '';
  try { text = readFileSync(file, 'utf8'); } catch { return { providers: [], current: null }; }
  const providers = [...text.matchAll(/^\s*\[model_providers\.("?)([^\]"]+)\1\]\s*$/gm)].map((m) => m[2]);
  /* 顶层的 model_provider = "x" (第一个 [段] 之前) */
  const top = text.split(/^\s*\[/m)[0];
  const current = /^\s*model_provider\s*=\s*"([^"]+)"/m.exec(top)?.[1] ?? null;
  return { providers: [...new Set(providers)], current };
}

/** config.toml 里登记的 MCP 名字 ([mcp_servers.<名字>], 不含 .env 之类的子表) */
export function listCodexMcpServers(): string[] {
  const file = join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'config.toml');
  let text = '';
  try { text = readFileSync(file, 'utf8'); } catch { return []; }
  const names = [...text.matchAll(/^\s*\[mcp_servers\.("([^"]+)"|[A-Za-z0-9_-]+)\]\s*$/gm)].map((m) => m[2] ?? m[1]!);
  return [...new Set(names)];
}

/** 设置 → codex 的 -c 覆盖 (app-server / 终端 / 列模型三处共用) */
export function codexOverridesFrom(s: OrchSettings): string[] {
  const out: string[] = [];
  if (s.codexProvider) out.push(`model_provider="${s.codexProvider.replace(/"/g, '')}"`);
  if (s.fastMcp) {
    for (const name of listCodexMcpServers()) {
      const key = /^[A-Za-z0-9_-]+$/.test(name) ? name : `"${name.replace(/"/g, '')}"`;
      out.push(`mcp_servers.${key}.startup_timeout_sec=${FAST_MCP_TIMEOUT_SEC}`);
    }
  }
  return out;
}
