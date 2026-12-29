import type { Tool } from '@mevrel/kernel/types/index.js';

const DEFAULT_SKIP = ['provider-supplement', 'verification-mandate'];
const CLI_ONLY_SKIP = ['markdown-format', 'browser-surface'];
const DEFAULT_TOOL_DESC_MAX = 120;

export function promptSkipSet(gui?: boolean): Set<string> {
  const raw = process.env.NEOX_PROMPT_SKIP?.trim();
  if (raw === 'none') return new Set();
  if (raw) return new Set(raw.split(',').map((s) => s.trim()).filter(Boolean));
  return new Set(gui ? DEFAULT_SKIP : [...DEFAULT_SKIP, ...CLI_ONLY_SKIP]);
}

const shortened = new WeakMap<Tool, Tool>();

function clip(s: unknown, n: number): unknown {
  if (typeof s !== 'string' || s.length <= n) return s;
  const firstPara = s.split(/\n\s*\n/)[0] ?? s;
  return (firstPara.length <= n ? firstPara : firstPara.slice(0, n)).trimEnd();
}

function clipSchema(schema: any, n: number): any {
  if (!schema || typeof schema !== 'object') return schema;
  if (Array.isArray(schema)) return schema.map((x) => clipSchema(x, n));
  const out: any = {};
  for (const [k, v] of Object.entries(schema)) out[k] = k === 'description' ? clip(v, n) : clipSchema(v, n);
  return out;
}

function toolDescMax(): number {
  const raw = process.env.NEOX_TOOL_DESC_MAX;
  if (raw === undefined || raw.trim() === '') return DEFAULT_TOOL_DESC_MAX;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** 工具说明截短 (0 = 不截)。同一个工具对象只算一次。 */
const KEEP_FULL = new Set(['generate_image', 'edit_image']);

export function shortenToolForExperiment(tool: Tool): Tool {
  const max = toolDescMax();
  if (!max || KEEP_FULL.has(tool.name)) return tool;
  const hit = shortened.get(tool);
  if (hit) return hit;
  const t = tool as any;
  const out = { ...t, description: clip(t.description, max), parameters: clipSchema(t.parameters, Math.max(40, Math.floor(max / 4))) } as Tool;
  shortened.set(tool, out);
  return out;
}
