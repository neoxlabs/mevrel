/**
 * 像服务报错的一句话 (中转站 / 上游常把错误塞进 200 的正文里)。
 * 要同时有「系统口吻」(当前 / 您的 / 请稍后 / please …) 和「出错词」才算 ——
 * 「修复接口调用失败」「Fix error handling」这类正常的编码任务标题不能误杀。
 * (原在 sideAgentAdapterImpl, 12-03 挪出来给会话列表的标题兜底共用)
 */
export function looksLikeServiceError(t: string): boolean {
  const voice = /(当前|您的|您已|请稍后|稍后再试|稍后重试|请重试|请联系|请检查|系统繁忙|please|try again|temporarily|your (account|request|quota))/i;
  const fault = /(异常|错误|失败|超时|繁忙|受限|不足|限流|用尽|未授权|无权|error|unavailable|limit|denied|invalid|exceeded|unauthori[sz]ed|forbidden)/i;
  return voice.test(t) && fault.test(t);
}

/** 会话标题是上游报错原文 (11-25 修起名前留下的老会话) → 用首条消息开头顶上; 没有就原样 */
export function sanitizeSessionTitle(name: string | undefined, firstMessage: string | undefined): string | undefined {
  if (!name || !looksLikeServiceError(name)) return name;
  const first = (firstMessage ?? '').replace(/\s+/g, ' ').trim();
  if (!first) return name;
  return first.length > 24 ? `${first.slice(0, 24)}…` : first;
}
