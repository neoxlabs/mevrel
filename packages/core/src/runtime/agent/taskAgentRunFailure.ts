import type { AgentRuntimeEvent, RunTaskResult } from '../runtimeTypes.js';
import { appendDiagLog } from './diagLogFile.js';

function normalizeMessage(message?: string | null): string | undefined {
  const normalized = message?.trim();
  return normalized ? normalized : undefined;
}

function logTaskAgentErrorEvent(tag: string, event: AgentRuntimeEvent) {
  let payload: any = null;
  try {
    /* 序列化时给 Error 对象友好处理 (默认 JSON.stringify 会丢 name/message/stack) */
    const safe = JSON.stringify(event, (_k, v) => {
      if (v instanceof Error) {
        return {
          __error_name: v.name,
          __error_message: v.message,
          __error_stack: v.stack,
          __error_cause: (v as any).cause,
        };
      }
      return v;
    }, 2);
    payload = safe;
    console.error(`[TASK_AGENT_ERR/${tag}]`, safe);
  } catch (e) {
    /* 序列化兜底, 至少打可见字段 */
    payload = {
      type: (event as any).type,
      message: (event as any).message,
      status: (event as any).status,
      keys: Object.keys(event as any),
    };
    console.error(`[TASK_AGENT_ERR/${tag}]`, payload);
  }
  appendDiagLog(`TASK_AGENT_ERR/${tag}`, payload);
}

const PRIORITY_PREFIX = '\x01P';
const PRIORITY_CLASSIFIED = 3;
const PRIORITY_ERROR = 2;
const PRIORITY_STATUS = 1;

function encodeWithPriority(message: string, priority: number): string {
  return `${PRIORITY_PREFIX}${priority}:${message}`;
}
function decodePriority(marked?: string): { priority: number; message: string } {
  if (!marked) return { priority: 0, message: '' };
  if (marked.startsWith(PRIORITY_PREFIX)) {
    const rest = marked.slice(PRIORITY_PREFIX.length);
    const colonIdx = rest.indexOf(':');
    if (colonIdx > 0) {
      const priority = parseInt(rest.slice(0, colonIdx), 10);
      if (!Number.isNaN(priority)) {
        return { priority, message: rest.slice(colonIdx + 1) };
      }
    }
  }
  return { priority: 0, message: marked };
}
/** 外部消费方 (resolveTaskAgentRunError 之外任何地方) 拿到 raw runtimeError 后调这个剥掉优先级前缀. */
export function stripCapturedErrorPriority(marked?: string): string | undefined {
  if (!marked) return marked;
  return decodePriority(marked).message || undefined;
}

function updateWithPriority(
  event: AgentRuntimeEvent,
  current: string | undefined,
  incomingPriority: number,
  tag: string,
): string | undefined {
  logTaskAgentErrorEvent(tag, event);
  const message = normalizeMessage((event as any).message);
  if (!message) return current;

  const { priority: currentPriority } = decodePriority(current);
  /* 严格大于才覆盖 — 同级不覆盖, 保留首个 (先到 = 距真实错因更近). */
  if (incomingPriority > currentPriority) {
    return encodeWithPriority(message, incomingPriority);
  }
  return current;
}

export function captureTaskAgentRuntimeError(
  event: AgentRuntimeEvent,
  current?: string,
): string | undefined {
  if (event.type === 'error_classified') {
    return updateWithPriority(event, current, PRIORITY_CLASSIFIED, 'classified');
  }

  if (event.type === 'error') {
    return updateWithPriority(event, current, PRIORITY_ERROR, 'error');
  }

  if (event.type === 'status' && event.status === 'error') {
    return updateWithPriority(event, current, PRIORITY_STATUS, 'status');
  }

  return current;
}

export const INTERRUPT_STATUS_LABEL = 'Task interrupted';

/**
 * 把 `Task interrupted` / `Task interrupted: <真正的原因>` 归一成"真正的原因"。
 *   · 只有标签 → undefined (等于没有错因, 别再往下游传)
 *   · 标签 + 原因 → 只留原因
 *   · 压根不是这个标签 → 原样返回
 */
export function stripInterruptLabel(message?: string): string | undefined {
  const text = normalizeMessage(message);
  if (!text) return undefined;
  if (text === INTERRUPT_STATUS_LABEL) return undefined;
  if (text.startsWith(`${INTERRUPT_STATUS_LABEL}:`)) {
    return normalizeMessage(text.slice(INTERRUPT_STATUS_LABEL.length + 1));
  }
  return text;
}

export function resolveTaskAgentRunError(
  summary: Pick<RunTaskResult, 'failed' | 'interrupted' | 'output'>,
  runtimeError: string | undefined,
  defaultMessage: string,
): string | null {
  const outputMessage = normalizeMessage(summary.output);
  if (summary.interrupted) {
    /* interrupted 只说明"这一轮没跑完", 没说明是谁/什么中断的。
     *
     *   原来这里直接 `return 'aborted'` 短路, 把已经捕获到的 runtimeError (网络断流、
     *   TLS、5xx…) 全丢了。后果: 网络抖一下和用户按停止在下游长得一模一样, 上层只能
     *   当"被中断"处理 —— explore 那边就会让模型重新派发, 几分钟和几万 token 白烧。
     *
     *   现在把真实原因带出去 (前缀保留 aborted 让既有判断继续成立), 调用方才能区分
     *   "可以自动重试的传输故障" 和 "用户不想跑了"。 */
    const cause = stripInterruptLabel(stripCapturedErrorPriority(runtimeError));
    return cause ? `aborted: ${cause}` : 'aborted';
  }
  /* runtimeError 从 captureTaskAgentRuntimeError 出来带内部 \x01P<priority>: 前缀, 剥掉 */
  const cleanRuntimeError = stripCapturedErrorPriority(runtimeError);
  if (summary.failed) {
    return normalizeMessage(cleanRuntimeError)
      || outputMessage
      || defaultMessage;
  }
  if (cleanRuntimeError) {
    if (decodePriority(runtimeError).priority === PRIORITY_STATUS && outputMessage && !/^error\s*:/i.test(outputMessage)) {
      return null;
    }
    return cleanRuntimeError;
  }

  if (outputMessage && /^error\s*:/i.test(outputMessage)) {
    return outputMessage.replace(/^error\s*:\s*/i, '') || defaultMessage;
  }
  return null;
}
