/**
 * MCP 连接失败: 把系统原文翻成一句中文短句。
 * 原文 (spawn xxx ENOENT 这类) 留在「查看详情」里, 卡片上只显示能看懂的一句。
 */
export function friendlyMcpError(raw: string): string {
  const msg = String(raw ?? '');
  if (/ENOENT/i.test(msg)) {
    const cmd = spawnedCommand(msg);
    return cmd ? `找不到命令 ${cmd}，确认已安装并在 PATH 里` : '找不到命令，确认已安装并在 PATH 里';
  }
  if (/EACCES|EPERM|permission denied/i.test(msg)) {
    const cmd = spawnedCommand(msg);
    return cmd ? `没有权限运行 ${cmd}` : '没有权限运行';
  }
  if (/ETIMEDOUT|ESOCKETTIMEDOUT|timed?\s*out|timeout|超时/i.test(msg)) return '连接超时';
  if (/\b401\b|\b403\b|unauthori[sz]ed|forbidden/i.test(msg)) return '鉴权失败，检查 Key';
  return '连接失败';
}

/** 从 `spawn xxx ENOENT` 这类原文里取被启动的命令名。 */
function spawnedCommand(msg: string): string | null {
  const m = msg.match(/spawn\s+([^\s'"]+)/i) || msg.match(/command\s+[‘'"]([^’'"]+)[’'"]/i);
  return m ? m[1] : null;
}
