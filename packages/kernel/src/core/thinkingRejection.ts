/**
 * 上游拒收思考参数 → 关思考重发一次 (12-03)。
 *
 * 实例 (11-27 stall.log): 中转站回 400「thinking: budget_tokens must be at least 1024 when type is enabled」,
 * 整轮直接失败。我们自己的 Anthropic 构造已经钉了 1024 下限, 这类错是中转站翻译参数时造的
 * (把 reasoning_effort=low 换算成过小的预算、或模型本身不收 thinking), 我们改不了它。
 * 跟 Claude Code 一样: 认出来就关掉思考再发一次, 同一次运行后面的请求都不带思考。
 *
 * 只认 400 类 (fatal_invalid) 且报错里明确点名思考参数的, 别的 400 照旧失败。
 */
import { ErrorCategory } from '../types/errors.js';

const THINKING_PARAM_RE = /\b(thinking|budget_tokens|reasoning_effort|reasoning|enable_thinking|output_config\.effort)\b/i;
/* 「上下文太长」之类的话里偶尔也会出现 reasoning 这个词 —— 只要像参数校验的报错 */
const PARAM_ERROR_RE = /(invalid|unsupported|not support|must be|is not allowed|unknown|unrecognized|cannot be|not permitted|extra inputs|不支持|无效|不合法)/i;

export function isThinkingParamRejected(err: { category?: unknown; message?: unknown } | null | undefined): boolean {
  if (!err || err.category !== ErrorCategory.FATAL_INVALID) return false;
  const msg = String(err.message ?? '');
  return THINKING_PARAM_RE.test(msg) && PARAM_ERROR_RE.test(msg);
}
