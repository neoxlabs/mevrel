
/** 安全字符集: 字母数字 + `_ . : -`。这几个在 URL path/query 里都不改变语义。 */
const UNSAFE = /[^A-Za-z0-9_.:-]/g;

/**
 * 把会话 id 清洗成能安全放进 header、且被上游拼进 URL 也不会截断的形状。
 *
 * 确定性: 同样的输入永远得到同样的输出 (prompt cache 分区键靠这个)。
 */
export function headerSafeSessionId(sessionId: string | null | undefined): string {
  return String(sessionId ?? '').replace(UNSAFE, '-');
}
