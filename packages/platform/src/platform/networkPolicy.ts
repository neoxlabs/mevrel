import {
  NETWORK_CATEGORIES,
  networkCategoryState,
  recentNetworkActivity,
  type NetworkActivityRecord,
  type NetworkCategory,
  type NetworkCategoryId,
  type NetworkCategoryStatus,
  type NetworkPrefs,
} from '@mevrel/kernel/platform/networkActivity.js';
import { loadConfig, saveConfig } from '../utils/config.js';

export {
  noteNetworkActivity,
  startNetworkActivityCollector,
  recentNetworkActivity,
  type NetworkActivityRecord,
  type NetworkCategoryId,
} from '@mevrel/kernel/platform/networkActivity.js';

export function readNetworkPrefs(): NetworkPrefs {
  const cfg = loadConfig();
  const allow: Partial<Record<NetworkCategoryId, boolean>> = {};
  const raw = cfg.network?.allow;
  if (raw && typeof raw === 'object') {
    for (const c of NETWORK_CATEGORIES) {
      if (typeof raw[c.id] === 'boolean') allow[c.id] = raw[c.id];
    }
  }
  if (typeof cfg.crashReports === 'boolean') allow['crash-reports'] = cfg.crashReports;
  return { optionalOff: cfg.network?.optionalOff === true, allow };
}

/* 闸门在热路径上 (每次会话变化都问一次「手机连接」开没开), 读盘结果留 2 秒;
 * 本进程改开关时立刻作废, 别的进程 (CLI) 改的最多晚 2 秒生效。 */
const PREFS_TTL_MS = 2_000;
let cached: { at: number; prefs: NetworkPrefs } | null = null;

function currentPrefs(): NetworkPrefs {
  const now = Date.now();
  if (cached && now - cached.at < PREFS_TTL_MS) return cached.prefs;
  let prefs: NetworkPrefs = {};
  try { prefs = readNetworkPrefs(); } catch { /* 用默认值 */ }
  cached = { at: now, prefs };
  return prefs;
}

/**
 * 这一类后台连接现在能不能发。读配置失败 → 按默认值算 (默认值就是发行版的出厂值,
 * 开源版的可选连接出厂就是关)。
 */
export function isNetworkAllowed(id: NetworkCategoryId): boolean {
  return networkCategoryState(id, currentPrefs()).allowed;
}

export interface NetworkCategoryView extends NetworkCategory {
  status: NetworkCategoryStatus;
  allowed: boolean;
}

export interface NetworkActivitySnapshot {
  optionalOff: boolean;
  categories: NetworkCategoryView[];
  recent: NetworkActivityRecord[];
}

/** 设置 →「网络活动」页的全部数据 (经 IPC 给渲染层)。 */
export function networkActivitySnapshot(limit = 100): NetworkActivitySnapshot {
  cached = null;
  const prefs = currentPrefs();
  return {
    optionalOff: prefs.optionalOff === true,
    categories: NETWORK_CATEGORIES.map((c) => ({ ...c, ...networkCategoryState(c.id, prefs) })),
    recent: recentNetworkActivity(limit),
  };
}

export type NetworkPrefsPatch =
  | { optionalOff: boolean }
  | { category: NetworkCategoryId; allowed: boolean };

/** 写开关。只认登记表里的可选类别; 「用时才连」的类别没有开关。 */
export function setNetworkPrefs(patch: NetworkPrefsPatch): void {
  cached = null;
  const cfg = loadConfig();
  if ('optionalOff' in patch) {
    cfg.network = { ...(cfg.network ?? {}), optionalOff: patch.optionalOff === true };
    saveConfig(cfg);
    return;
  }
  const cat = NETWORK_CATEGORIES.find((c) => c.id === patch.category);
  if (!cat || !cat.optional || !cat.available) return;
  const allowed = patch.allowed === true;
  if (cat.id === 'crash-reports') {
    cfg.crashReports = allowed;
    cfg.crashReportsDecided = true;
  } else {
    cfg.network = { ...(cfg.network ?? {}), allow: { ...(cfg.network?.allow ?? {}), [cat.id]: allowed } };
  }
  saveConfig(cfg);
}
