/**
 * E-04 凭据零外泄: 回给界面 / 写进记录的错误文字先过一遍, 把长得像密钥的东西打码。
 *   e.message / CLI 的 stderr 是别人写的, 保不准把 Authorization 头、带 key 的 URL、JWT 原样带出来。
 */
const PATTERNS: Array<[RegExp, string]> = [
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 ***'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/g, 'eyJ***'],
  [/\b(sk|ak|rk|pk)-[A-Za-z0-9_-]{12,}/g, '$1-***'],
  [/([?&](?:key|api_key|apikey|token|access_token|auth)=)[^&\s"']+/gi, '$1***'],
  [/("?(?:api[_-]?key|access_token|refresh_token|authorization|x-dsh-auth-token|password|secret)"?\s*[:=]\s*"?)(?!(?:Bearer|Basic)\b|\*\*\*)[^"\s,}]{6,}/gi, '$1***'],
];

export function redactSecrets(s: string): string {
  let out = s;
  for (const [re, to] of PATTERNS) out = out.replace(re, to);
  return out;
}

/** catch 里的 e → 给界面看的一句话 (打过码, 最多 300 字) */
export function safeError(e: unknown): string {
  return redactSecrets(e instanceof Error ? e.message : String(e)).slice(0, 300);
}
