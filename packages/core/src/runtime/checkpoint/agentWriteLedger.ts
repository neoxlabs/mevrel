
import { getCurrentChatSessionId } from '../shell/chatSessionContext.js';
import { cliLogger } from '@mevrel/kernel/platform/cliLogger.js';

export interface AgentWrite {
  /** 发起写入的 chat 会话; 工具不在 chat 里跑 (单测 / 脚本) 时为 undefined */
  sessionId: string | undefined;
  /** 即将被写 / 删 / 改名的绝对路径 (文件或目录) */
  absPath: string;
}

type Listener = (write: AgentWrite) => Promise<void> | void;

const listeners = new Set<Listener>();

/** 快照实例在 init 时订阅, destroy 时退订 */
export function onAgentWrite(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** 登记等待上限 —— 存原样只是一次 hash-object, 正常几毫秒; 再慢也不能拖住真正的写入 */
const NOTE_TIMEOUT_MS = 3_000;

/**
 * 写文件之前调。绝不抛、最多等 NOTE_TIMEOUT_MS —— 登记失败只影响这个文件能不能撤销,
 * 不能连累写入本身。
 */
export async function noteAgentWrite(absPath: string): Promise<void> {
  if (!absPath || listeners.size === 0) return;
  const write: AgentWrite = { sessionId: getCurrentChatSessionId(), absPath };
  const all = Promise.all([...listeners].map(async (l) => {
    try { await l(write); } catch (err) {
      cliLogger.warn('CHECKPOINT', `noteAgentWrite listener failed for ${absPath}: ${(err as Error)?.message ?? err}`);
    }
  }));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      cliLogger.warn('CHECKPOINT', `noteAgentWrite 超过 ${NOTE_TIMEOUT_MS}ms, 不再等: ${absPath}`);
      resolve();
    }, NOTE_TIMEOUT_MS);
    (timer as { unref?: () => void }).unref?.();
  });
  try {
    await Promise.race([all, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
