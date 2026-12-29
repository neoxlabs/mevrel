
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import { neoxHome } from '@mevrel/kernel/platform/neoxHome.js';
import { findInstall } from '../director/detect.js';

export type ClaudeModel = { id: string; label: string; family: string };

const FAMILIES = ['fable', 'opus', 'sonnet', 'haiku'] as const;
const RE = /claude-(fable|opus|sonnet|haiku)-(\d{1,2})-(\d{1,2})(?![\d-])/g;

/** 纯函数: 一堆模型名 → 去重排好 (只要 4 代及以后、带小版本的) */
export function pickClaudeModels(ids: Iterable<string>): ClaudeModel[] {
  const seen = new Map<string, { family: string; major: number; minor: number }>();
  for (const raw of ids) {
    const m = /^claude-(fable|opus|sonnet|haiku)-(\d{1,2})-(\d{1,2})$/.exec(raw);
    if (!m) continue;
    const major = Number(m[2]); const minor = Number(m[3]);
    if (major < 4 || minor > 9) continue;
    seen.set(raw, { family: m[1], major, minor });
  }
  return [...seen.entries()]
    .sort(([, a], [, b]) => FAMILIES.indexOf(a.family as never) - FAMILIES.indexOf(b.family as never) || b.major - a.major || b.minor - a.minor)
    .map(([id, v]) => ({ id, family: v.family, label: `${v.family[0].toUpperCase()}${v.family.slice(1)} ${v.major}.${v.minor}` }));
}

/** 按块扫一个大文件里的模型名 (块之间留 64 字节重叠, 不会切断名字) */
async function scanFile(file: string): Promise<Set<string>> {
  const found = new Set<string>();
  const fh = await fsp.open(file, 'r');
  try {
    const CHUNK = 8 * 1024 * 1024; const OVERLAP = 64;
    const buf = Buffer.alloc(CHUNK + OVERLAP);
    let pos = 0; let carry = 0;
    for (;;) {
      const { bytesRead } = await fh.read(buf, carry, CHUNK, pos);
      if (!bytesRead) break;
      const total = carry + bytesRead;
      for (const m of buf.toString('latin1', 0, total).matchAll(RE)) found.add(m[0]);
      /* 末尾 64 字节挪到开头, 跟下一块拼起来再扫 */
      const keep = Math.min(OVERLAP, total);
      buf.copy(buf, 0, total - keep, total);
      carry = keep;
      pos += bytesRead;
      /* 让出事件循环, 别卡主进程 */
      await new Promise((r) => setImmediate(r));
    }
  } finally { await fh.close(); }
  return found;
}

type Cached = { key: string; models: ClaudeModel[] };
let mem: Cached | null = null;
let running: Promise<ClaudeModel[]> | null = null;
const cacheFile = () => neoxHome('agent-hub', 'claude-models.json');

/** 装着的 Claude Code 认识哪些模型; 没装 / 读不了 → [] */
export async function claudeModels(): Promise<ClaudeModel[]> {
  const found = findInstall('claude');
  if (!found) return [];
  let real: string; let st: fs.Stats;
  try { real = fs.realpathSync(found.path); st = fs.statSync(real); } catch { return []; }
  const key = `${real}|${st.size}|${Math.round(st.mtimeMs)}`;
  if (mem?.key === key) return mem.models;
  try {
    const disk = JSON.parse(fs.readFileSync(cacheFile(), 'utf8')) as Cached;
    if (disk?.key === key && Array.isArray(disk.models)) { mem = disk; return disk.models; }
  } catch { /* 没缓存 */ }
  running ??= scanFile(real).then((ids) => {
    const models = pickClaudeModels(ids);
    mem = { key, models };
    try { fs.mkdirSync(path.dirname(cacheFile()), { recursive: true }); fs.writeFileSync(cacheFile(), JSON.stringify(mem)); } catch { /* 存不了下次再扫 */ }
    return models;
  }).catch(() => []).finally(() => { running = null; });
  return running;
}
