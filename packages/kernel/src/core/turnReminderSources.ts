/**
 * 每轮提醒的来源 —— runner 每轮顶部问一遍, 有话就以 reminder 追加到对话尾部。
 *
 * 为什么是注册表而不是在 runner 里写死: 提醒的内容在上层 (core) —— 比如团队看板 (谁在跑、
 * 谁在改哪个文件、真实检查结果)。kernel 不认识这些概念, 只负责在对的时机、用不破前缀缓存的方式
 * (appendReminder, 跟 agentMessageBus 同一条路) 放进去。
 *
 * 来源自己决定「这一轮有没有新东西」—— 没变化就返回 null, 别每轮重复塞同一段。
 */

export type TurnReminderSource = (ctx: { sessionId: string; iteration: number }) => string | null | undefined;

const sources = new Map<string, TurnReminderSource>();

/** 同一个 key 重复注册会替换 (热重载 / 多次装配不叠加) */
export function registerTurnReminderSource(key: string, fn: TurnReminderSource): () => void {
  sources.set(key, fn);
  return () => { if (sources.get(key) === fn) sources.delete(key); };
}

export function collectTurnReminders(sessionId: string, iteration: number): string[] {
  const out: string[] = [];
  for (const fn of sources.values()) {
    try {
      const text = fn({ sessionId, iteration });
      if (text && text.trim()) out.push(text);
    } catch {
      /* 某个来源出错不影响这一轮 */
    }
  }
  return out;
}
