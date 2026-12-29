/** Key 验证失败 → 一句人话 + 该干嘛 (上游原文另放悬停) —— 12-03 BYOK 极简化 */
export function friendlyKeyError(raw: string, zh: boolean): string {
  const s = raw || '';
  if (/\b40[13]\b|invalid|unauthori|authentication|密钥无效|未授权|forbidden/i.test(s)) {
    return zh ? 'Key 不对 —— 回官网复制完整的 Key 再粘一次' : 'Wrong key — copy the full key from the site and paste again';
  }
  if (/\b402\b|insufficient|balance|余额|欠费|quota|billing/i.test(s)) {
    return zh ? 'Key 是对的, 但账号余额不足 —— 去官网充值后就能用' : 'Key is fine but the account has no balance — top up and it will work';
  }
  if (/\b429\b|rate.?limit|频率|too many/i.test(s)) {
    return zh ? 'Key 是对的, 但请求太频繁 —— 稍等一分钟再试' : 'Key is fine but rate-limited — try again in a minute';
  }
  if (/ENOTFOUND|ECONN|ETIMEDOUT|timeout|超时|network|fetch failed|连不上|socket/i.test(s)) {
    return zh ? '连不上服务商 —— 检查网络或代理后再试' : 'Can’t reach the provider — check your network or proxy';
  }
  return zh ? `没通过: ${s.slice(0, 120)}` : `Didn’t work: ${s.slice(0, 120)}`;
}
