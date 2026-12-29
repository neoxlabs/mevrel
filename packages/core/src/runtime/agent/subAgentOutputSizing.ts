
const DEFAULT_MAX_OUTPUT_CHARS = 8000;
const HEAD_RATIO = 0.6;  // head 占 60%, tail 占 40% (前面更重要)
const MAX_OUTPUT_CHARS_CAP = 100_000;

function getLimit(): number {
  const env = Number(process.env.NEOX_AGENT_TOOL_MAX_OUTPUT_CHARS);
  if (Number.isFinite(env) && env >= 1000) return Math.min(MAX_OUTPUT_CHARS_CAP, Math.floor(env));
  return DEFAULT_MAX_OUTPUT_CHARS;
}

export interface SizingResult {
  output: string;
  truncated: boolean;
  originalLength: number;
}

/**
 * 输入是子 agent 完整 output, 输出是可能被 head/tail 裁过的 output + 元数据.
 * 不截 < limit 的输出; 截过的会自动加 "[output truncated]" 尾标注。
 */
export function sizeSubAgentOutput(
  output: string,
  opts?: { limit?: number; agentRole?: string },
): SizingResult {
  const text = output ?? '';
  const len = text.length;
  const limit = opts?.limit ?? getLimit();

  if (len <= limit) {
    return { output: text, truncated: false, originalLength: len };
  }

  const headBudget = Math.floor(limit * HEAD_RATIO);
  const tailBudget = limit - headBudget;
  const chars = Array.from(text);
  const head = chars.slice(0, headBudget).join('');
  const tail = chars.slice(-tailBudget).join('');

  /* 拼接时尽量在自然分界 (换行) 处切, 避免在 token 中间断 */
  const headTrimmed = head.replace(/[^\n]*$/, ''); // 退到最近的 \n
  const tailTrimmed = tail.replace(/^[^\n]*/, ''); // 跳到下一个 \n
  const effectiveHead = headTrimmed.length > headBudget * 0.5 ? headTrimmed : head;
  const effectiveTail = tailTrimmed.length > tailBudget * 0.5 ? tailTrimmed : tail;

  const skippedChars = len - effectiveHead.length - effectiveTail.length;
  const safeRole = opts?.agentRole?.trim() || 'sub-agent';
  const note = `\n\n[...output truncated for ${safeRole} — skipped ${skippedChars} chars from middle. Total ${len} chars. If you need the missing region, re-spawn a focused sub-agent with a narrower question.]\n\n`;

  return {
    output: effectiveHead + note + effectiveTail,
    truncated: true,
    originalLength: len,
  };
}
