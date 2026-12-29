import { redactSecrets } from '../../agentHub/redact.js';

const ERROR_LINE = /^\s*(?:[A-Za-z]*Error|error|ERROR|fatal|FATAL)\s*:\s*\S/;

/** 跟着 stderr 一块块喂, 记住第一行报错 (跨块的半行也能拼上) */
export function createStderrReason() {
  let first = '';
  let partial = '';
  return {
    feed(chunk: string): void {
      if (first) return;
      const lines = (partial + chunk).split(/\r?\n/);
      partial = lines.pop() ?? '';
      if (partial.length > 4000) partial = partial.slice(0, 4000);
      for (const l of lines) {
        if (ERROR_LINE.test(l)) { first = l.trim().slice(0, 300); return; }
      }
    },
    /** 失败说明: 有第一行报错用它, 否则 stderr 尾巴 */
    reason(tail: string): string {
      const f = first || (ERROR_LINE.test(partial) ? partial.trim().slice(0, 300) : '');
      /* E-04 stderr 是 CLI 写的, 可能带 token —— 进对话 / 记录前打码 */
      return explainAgentError(redactSecrets(f || tail.slice(-400)));
    },
  };
}

/** 几家 CLI 自己的报错 → 用户能照着做的一句 (原文留在后面) */
export function explainAgentError(msg: string): string {
  /* ZCode 命令行不认 App 里选的模型, 它自己没有默认模型就直接拒 (11-27 本机 0.17.1) */
  if (/Select a model before sending a message/i.test(msg)) {
    return `ZCode 命令行还没有默认模型 —— 在控制台里打开 ZCode 选一个模型后再派 (${msg.replace(/\s*\(traceId:[^)]*\)/, '')})`;
  }
  return msg;
}
