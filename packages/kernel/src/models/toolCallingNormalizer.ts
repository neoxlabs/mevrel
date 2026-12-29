
import { randomBytes } from 'node:crypto';

export interface InternalToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

function makeId(): string {
  return `call_${Date.now()}_${randomBytes(4).toString('hex')}`;
}

/* ─────────────────────────  Claude ─────────────────────────────────── */

export interface ClaudeToolUseBlock {
  type: 'tool_use';
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
}

export function fromClaudeToolUse(block: ClaudeToolUseBlock): InternalToolCall | null {
  if (!block || block.type !== 'tool_use' || !block.name) return null;
  const argsStr = block.input !== undefined ? JSON.stringify(block.input) : '{}';
  return {
    id: block.id ?? makeId(),
    type: 'function',
    function: {
      name: block.name,
      arguments: argsStr,
    },
  };
}

export function toClaudeToolUse(tc: InternalToolCall): ClaudeToolUseBlock {
  let input: Record<string, unknown> = {};
  try {
    input = tc.function.arguments ? JSON.parse(tc.function.arguments) : {};
  } catch {
    /* 非法 JSON — 包成 _raw 字段, 至少不丢内容; downstream 应正常 tool_error */
    input = { _raw: tc.function.arguments };
  }
  return {
    type: 'tool_use',
    id: tc.id,
    name: tc.function.name,
    input,
  };
}

/* ─────────────────────────  OpenAI ─────────────────────────────────── */

export interface OpenAIToolCall {
  id?: string;
  type?: 'function';
  function?: {
    name?: string;
    arguments?: string;
  };
}

export function fromOpenAIToolCall(tc: OpenAIToolCall): InternalToolCall | null {
  if (!tc?.function?.name) return null;
  return {
    id: tc.id ?? makeId(),
    type: 'function',
    function: {
      name: tc.function.name,
      arguments: tc.function.arguments ?? '{}',
    },
  };
}

/* OpenAI 形态就是内部形态, 反向是 identity */
export function toOpenAIToolCall(tc: InternalToolCall): InternalToolCall {
  return tc;
}

/* ─────────────────────────  Gemini ─────────────────────────────────── */

export interface GeminiFunctionCall {
  /** Gemini 是嵌套 functionCall.name / args 形态; 官方 API 的 id 在 functionCall 内 */
  functionCall?: {
    id?: string;
    name?: string;
    args?: unknown;
  };
  /** 部分 SDK 把 id 单独发出来 (response_id 或 callId) */
  id?: string;
}

/**
 * args → JSON 字符串规范化 (从 gemini.ts 上移, 单一实现):
 * Gemini 偶发把 args 给成字符串 (裸值或已 stringify 的 JSON), 也可能是 null。
 */
export function normalizeFunctionArgs(args: unknown): string {
  if (args === null || args === undefined) {
    return '{}';
  }
  if (typeof args === 'string') {
    const trimmed = args.trim();
    if (!trimmed) {
      return '{}';
    }
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      return trimmed;
    }
    return JSON.stringify({ value: trimmed });
  }
  try {
    return JSON.stringify(args);
  } catch {
    return '{}';
  }
}

export function fromGeminiFunctionCall(g: GeminiFunctionCall): InternalToolCall | null {
  const name = g?.functionCall?.name;
  if (!name) return null;
  return {
    id: g.functionCall?.id ?? g.id ?? makeId(),
    type: 'function',
    function: {
      name,
      arguments: normalizeFunctionArgs(g.functionCall?.args),
    },
  };
}

export function toGeminiFunctionCall(tc: InternalToolCall): GeminiFunctionCall {
  let args: Record<string, unknown> = {};
  try {
    args = tc.function.arguments ? JSON.parse(tc.function.arguments) : {};
  } catch {
    args = { _raw: tc.function.arguments };
  }
  return {
    id: tc.id,
    functionCall: {
      name: tc.function.name,
      args,
    },
  };
}

/* ─────────────────────────  统一入口  ───────────────────────────────── */

export type ToolCallWireFormat = 'openai-function' | 'anthropic-blocks' | 'gemini-function';

export function fromWireFormat(format: ToolCallWireFormat, raw: unknown): InternalToolCall | null {
  switch (format) {
    case 'anthropic-blocks':
      return fromClaudeToolUse(raw as ClaudeToolUseBlock);
    case 'openai-function':
      return fromOpenAIToolCall(raw as OpenAIToolCall);
    case 'gemini-function':
      return fromGeminiFunctionCall(raw as GeminiFunctionCall);
    default:
      return null;
  }
}

export function toWireFormat(format: ToolCallWireFormat, tc: InternalToolCall): unknown {
  switch (format) {
    case 'anthropic-blocks':
      return toClaudeToolUse(tc);
    case 'openai-function':
      return toOpenAIToolCall(tc);
    case 'gemini-function':
      return toGeminiFunctionCall(tc);
    default:
      return tc;
  }
}
