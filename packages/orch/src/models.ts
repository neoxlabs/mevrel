/**
 * 各家 Agent 自己的模型 + 推理档 (输入框模型胶囊用)。
 *   · Codex: 起一次 app-server 问 model/list (模型 + 各自支持的推理档) 和 config/read (用户 config.toml 里的默认)。
 *   · Claude Code: SDK 没有列模型的接口, 用 CLI 认的别名 (default / opus / sonnet / haiku)。
 * 结果缓存 5 分钟 —— 每开一次菜单就起一个进程太浪费。
 */
import { closeSync, openSync, readFileSync, readSync, realpathSync, statSync } from 'node:fs';
import { open, realpath, stat } from 'node:fs/promises';
import { detectAgentAsync } from './catalog.js';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { StdioJsonRpc } from './rpc/stdioJsonRpc.js';
import { OpenCodeAgentHarness, PiAgentHarness } from '@mevrel/harness';
import type { AgentId } from './types.js';

export interface AgentModel {
  id: string;
  name: string;
  /** 这个模型支持的推理档 (空 = 不可调) */
  efforts: string[];
  defaultEffort?: string;
  /** 快速档 (Codex service tier, 如 priority = 1.5 倍速度、用量更多); 没有 = 不支持 */
  fastTier?: { id: string; name: string; description?: string };
}

export interface AgentModels {
  models: AgentModel[];
  /** 对方配置里的默认 (会话没单独选时就用它) */
  defaultModel?: string;
  defaultEffort?: string;
  /** 对方配置里默认开着快速档 */
  defaultFast?: boolean;
  error?: string;
}

/* ── Claude Code 的模型 ──
 * SDK / CLI 都没有列模型的接口, 但 CLI 里打包了一份完整的模型目录 (Opus 5.5 / 5 / 4.8 / 4.7 / 4.6 …, Sonnet、Fable、Haiku),
 * 每个带展示名、能力 (effort / xhigh_effort / max_effort) 和默认档。直接从本机装的 claude 里读 —— Claude Code 升级加了新模型,
 * 这里自动跟上, 不用我们改代码。读不到 (换了打包方式) 才用下面的兜底表。 */
interface ClaudeEntry { id: string; family: string; name: string; efforts: string[]; defaultEffort?: string }
const FAMILY_ORDER = ['opus', 'sonnet', 'fable', 'haiku'];
const CLAUDE_FALLBACK: ClaudeEntry[] = [
  { id: 'claude-opus-5-6', family: 'opus', name: 'Opus 5.6', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: 'medium' },
  { id: 'claude-sonnet-5-6', family: 'sonnet', name: 'Sonnet 5.6', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: 'medium' },
  { id: 'claude-opus-5-5', family: 'opus', name: 'Opus 5.5', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: 'medium' },
  { id: 'claude-sonnet-5-5', family: 'sonnet', name: 'Sonnet 5.5', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
  { id: 'claude-fable-5-2', family: 'fable', name: 'Fable 5.2', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
  { id: 'claude-haiku-5-5', family: 'haiku', name: 'Haiku 5.5', efforts: [] },
];

export function parseCatalogEntry(raw: string): ClaudeEntry | null {
  /* 只看这一条: 截到下一条目录项之前, 不然 default_effort 会读到下一个模型的 */
  const next = raw.indexOf('{id:"claude-', 1);
  const chunk = next > 0 ? raw.slice(0, next) : raw;
  const head = /^\{id:"(claude-[a-z0-9-]+)",family:"([a-z]+)",display_name:"([^"]+)"/.exec(chunk);
  if (!head) return null;
  const caps = /capabilities:\[([^\]]*)\]/.exec(chunk)?.[1] ?? '';
  const has = (c: string) => caps.includes(`"${c}"`);
  const efforts = has('effort') ? ['low', 'medium', 'high', ...(has('xhigh_effort') ? ['xhigh'] : []), ...(has('max_effort') ? ['max'] : [])] : [];
  return { id: head[1]!, family: head[2]!, name: head[3]!, efforts, defaultEffort: /default_effort:"([a-z]+)"/.exec(chunk)?.[1] };
}

const catalogCache = new Map<string, ClaudeEntry[]>();
/** 扫 claude 可执行文件 (原生包 300MB+, 分块读, 按路径 + 修改时间缓存) */
function readClaudeCatalog(bin: string): ClaudeEntry[] {
  let file = bin;
  try { file = realpathSync(bin); } catch { /* 用原路径 */ }
  let key = file;
  try { key = `${file}:${statSync(file).mtimeMs}`; } catch { return []; }
  const hit = catalogCache.get(key);
  if (hit) return hit;
  const found = new Map<string, ClaudeEntry>();
  const fd = openSync(file, 'r');
  try {
    const size = 8 << 20, overlap = 4096;
    const buf = Buffer.alloc(size + overlap);
    const span = 3000; /* 一条目录项最多看这么长; 块尾不够长的留给下一块 (overlap > span) */
    let carry = 0, pos = 0;
    for (;;) {
      const n = readSync(fd, buf, carry, size, pos);
      if (n <= 0) break;
      const total = carry + n;
      const last = n < size;
      const text = buf.toString('latin1', 0, total);
      for (let i = text.indexOf('{id:"claude-'); i >= 0; i = text.indexOf('{id:"claude-', i + 1)) {
        if (!last && i > total - span) break;
        const e = parseCatalogEntry(text.slice(i, i + span));
        if (e && !found.has(e.id)) found.set(e.id, e);
      }
      if (last) break;
      pos += n;
      const keep = Math.min(overlap, total);
      buf.copy(buf, 0, total - keep, total);
      carry = keep;
    }
  } finally { closeSync(fd); }
  /* 3.x 已下线; mythos 不对普通账号开放 */
  const list = [...found.values()].filter((e) => FAMILY_ORDER.includes(e.family) && !/^claude-3-/.test(e.id));
  catalogCache.set(key, list);
  return list;
}

async function warmClaudeCatalog(bin: string): Promise<void> {
  let file = bin;
  try { file = await realpath(bin); } catch { /* 用原路径 */ }
  let key = file;
  try { key = `${file}:${(await stat(file)).mtimeMs}`; } catch { return; }
  if (catalogCache.has(key)) return;
  const found = new Map<string, ClaudeEntry>();
  const fh = await open(file, 'r');
  try {
    const size = 8 << 20, overlap = 4096, span = 3000;
    const buf = Buffer.alloc(size + overlap);
    let carry = 0, pos = 0;
    for (;;) {
      const { bytesRead: n } = await fh.read(buf, carry, size, pos);
      if (n <= 0) break;
      const total = carry + n;
      const last = n < size;
      const text = buf.toString('latin1', 0, total);
      for (let i = text.indexOf('{id:"claude-'); i >= 0; i = text.indexOf('{id:"claude-', i + 1)) {
        if (!last && i > total - span) break;
        const e = parseCatalogEntry(text.slice(i, i + span));
        if (e && !found.has(e.id)) found.set(e.id, e);
      }
      if (last) break;
      pos += n;
      const keep = Math.min(overlap, total);
      buf.copy(buf, 0, total - keep, total);
      carry = keep;
    }
  } finally { await fh.close(); }
  catalogCache.set(key, [...found.values()].filter((e) => FAMILY_ORDER.includes(e.family) && !/^claude-3-/.test(e.id)));
}

/** 版本号排序用: claude-opus-4-8 → [4, 8]; claude-opus-5 → [5, 0] */
const versionOf = (id: string) => (id.match(/-(\d+)(?:-(\d+))?$/) ?? []).slice(1).map((x) => Number(x ?? 0));

export function claudeModels(bin?: string): AgentModels {
  let cfg: any = {};
  try {
    const dir = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
    cfg = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8'));
  } catch { /* 没配过就用 CLI 自己的默认 */ }
  let entries: ClaudeEntry[] = [];
  try { if (bin) entries = readClaudeCatalog(bin); } catch { /* 读不了就用兜底 */ }
  if (!entries.length) entries = CLAUDE_FALLBACK;

  /* 每一族最新的放上面 (Opus → Sonnet → Fable → Haiku), 其余按族、按版本从新到旧收进「较早模型」 */
  const byFamily = new Map<string, ClaudeEntry[]>();
  for (const e of entries) byFamily.set(e.family, [...(byFamily.get(e.family) ?? []), e]);
  const newer = (a: ClaudeEntry, b: ClaudeEntry) => {
    const [a1 = 0, a2 = 0] = versionOf(a.id), [b1 = 0, b2 = 0] = versionOf(b.id);
    return b1 - a1 || b2 - a2;
  };
  const families = FAMILY_ORDER.filter((f) => byFamily.has(f)).map((f) => byFamily.get(f)!.sort(newer));
  const latest = families.map((l) => l[0]!);
  const older = families.flatMap((l) => l.slice(1));

  /* 档位: 用户自己的设置优先 —— 顶层 effortLevel (旧写法), 或 modelSettings["claude-opus-5-5"].effortLevel (按模型) */
  const perModel: Record<string, { effortLevel?: string }> = cfg.modelSettings && typeof cfg.modelSettings === 'object' ? cfg.modelSettings : {};
  const toModel = (e: ClaudeEntry): AgentModel => ({
    id: e.id,
    /* 目录里是「Opus 5.5」, 对外叫全名「Claude Opus 5.5」(跟 Codex 那边「GPT-6 Astra」一样带品牌) */
    name: /^claude\b/i.test(e.name) ? e.name : `Claude ${e.name}`,
    efforts: e.efforts,
    defaultEffort: e.efforts.length ? (perModel[e.id]?.effortLevel ?? e.defaultEffort ?? 'high') : undefined,
  });
  const models = [...latest, ...older].map(toModel);

  /* 设置里的 model 可能是别名 (opus / opus[1m]) 或全名: 别名落到这一族最新的那个, 胶囊上才能显示具体版本 */
  const raw = typeof cfg.model === 'string' ? cfg.model.replace(/\[.*\]$/, '') : undefined;
  const def = raw ? (models.find((m) => m.id === raw)?.id ?? latest.find((e) => e.family === raw)?.id ?? raw) : latest[0]?.id;
  if (def && !models.some((m) => m.id === def)) models.unshift({ id: def, name: def, efforts: [] });
  return {
    models,
    defaultModel: def,
    defaultEffort: typeof cfg.effortLevel === 'string' ? cfg.effortLevel : undefined,
  };
}

async function codexModels(configOverrides: string[]): Promise<AgentModels> {
  const args = ['app-server'];
  for (const kv of configOverrides) args.push('-c', kv);
  const rpc = new StdioJsonRpc('codex', args, {});
  try {
    await rpc.request('initialize', { clientInfo: { name: 'neox-orch', title: 'Neox Orch', version: '0.1.0' }, capabilities: null }, 20_000);
    rpc.notify('initialized', {});
    const [list, cfg]: any[] = await Promise.all([
      rpc.request('model/list', {}, 20_000),
      rpc.request('config/read', {}, 20_000).catch(() => null),
    ]);
    const models: AgentModel[] = (Array.isArray(list?.data) ? list.data : [])
      .filter((m: any) => m && !m.hidden)
      .map((m: any) => ({
        id: String(m.model ?? m.id),
        name: String(m.displayName ?? m.model ?? m.id),
        efforts: (Array.isArray(m.supportedReasoningEfforts) ? m.supportedReasoningEfforts : []).map((e: any) => String(e.reasoningEffort)).filter(Boolean),
        defaultEffort: m.defaultReasoningEffort ?? undefined,
        fastTier: Array.isArray(m.serviceTiers) && m.serviceTiers[0]?.id
          ? { id: String(m.serviceTiers[0].id), name: String(m.serviceTiers[0].name ?? 'Fast'), description: m.serviceTiers[0].description ?? undefined }
          : undefined,
      }));
    const def = list?.data?.find?.((m: any) => m?.isDefault);
    return {
      models,
      defaultModel: cfg?.config?.model ?? def?.model ?? models[0]?.id,
      defaultEffort: cfg?.config?.model_reasoning_effort ?? def?.defaultReasoningEffort ?? undefined,
      defaultFast: !!cfg?.config?.service_tier && cfg.config.service_tier !== 'default',
    };
  } finally {
    rpc.kill();
  }
}

const cache = new Map<string, { at: number; v: AgentModels }>();
/** 换了服务商 (不同服务商的模型目录不一样) → 下次重新问 */
export function clearModelCache(): void { cache.clear(); }

export async function listAgentModels(agent: AgentId, opts: { codexConfigOverrides?: string[] } = {}): Promise<AgentModels> {
  const hit = cache.get(agent);
  if (hit && Date.now() - hit.at < 5 * 60_000) return hit.v;
  let v: AgentModels;
  try {
    v = agent === 'codex' ? await codexModels(opts.codexConfigOverrides ?? [])
      : agent === 'claude_code' ? await (async () => {
        const bin = (await detectAgentAsync('claude_code')).path ?? undefined;
        if (bin) await warmClaudeCatalog(bin).catch(() => {});
        return claudeModels(bin);
      })()
      : agent === 'pi' ? await (async () => {
        const bin = (await detectAgentAsync('pi')).path ?? undefined;
        const list = await new PiAgentHarness({ binary: bin }).listModels();
        return {
          models: list.map((m) => ({
            id: m.id,
            name: m.name,
            efforts: m.reasoning ? ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] : [],
          })),
          defaultModel: list[0]?.id,
        };
      })()
      : agent === 'opencode' ? await (async () => {
        const bin = (await detectAgentAsync('opencode')).path ?? undefined;
        const list = await new OpenCodeAgentHarness({ binary: bin }).listModels();
        return {
          models: list.map((m) => ({ id: m.id, name: m.name, efforts: [] })),
          defaultModel: list[0]?.id,
        };
      })()
      : { models: [] };
  } catch (err: any) {
    return { models: [], error: String(err?.message ?? err) };
  }
  cache.set(agent, { at: Date.now(), v });
  return v;
}
