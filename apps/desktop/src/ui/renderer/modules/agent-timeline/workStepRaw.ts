import type { WorkRaw } from './types';

interface EntryLike {
  type?: string;
  toolName?: string;
  toolArgs?: unknown;
  output?: unknown;
  success?: boolean;
}

const SKILL_TOOLS = new Set(['skill', 'use_skill', 'load_skill', 'read_skill']);

/** 时间线条目 → { workRaw }; 不是工具调用返回空对象 (调用方直接展开进 step) */
export function workRawOf(e: EntryLike): { workRaw?: WorkRaw } {
  if (!e.toolName || e.type === 'thinking') return {};
  let tool = e.toolName.toLowerCase();
  let args = e.toolArgs && typeof e.toolArgs === 'object' ? (e.toolArgs as Record<string, unknown>) : undefined;
  /* call_tool 包一层的 (延迟加载的工具): 拆出里面真正的工具和入参 */
  if (tool === 'call_tool' && args) {
    const inner = (typeof args.name === 'string' && args.name) || (typeof args.tool === 'string' && args.tool) || '';
    if (inner) {
      tool = inner.toLowerCase();
      const a = args.args ?? args.arguments ?? args.input;
      args = a && typeof a === 'object' ? (a as Record<string, unknown>) : undefined;
    }
  }
  /* 技能正文不给用户看 (11-17 用户定: 内置技能是我们的东西, 跟设置页不列内置技能同一口径) —— 「用技能 · 合同审查」一行就够, 不能点开 */
  if (SKILL_TOOLS.has(tool)) return {};
  return {
    workRaw: {
      tool,
      args,
      output: typeof e.output === 'string' ? e.output : undefined,
      failed: e.type === 'tool_error' || e.success === false,
    },
  };
}

/** RowStep (cell 行 / legacy 行 / 原始 step) 上的原始调用 */
export function rowStepWorkRaw(s: unknown): WorkRaw | undefined {
  const x = s as { workRaw?: WorkRaw; step?: { workRaw?: WorkRaw } } | null | undefined;
  return x?.workRaw ?? x?.step?.workRaw;
}
