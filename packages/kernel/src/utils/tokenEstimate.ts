
const ASCII_BYTES_PER_TOKEN = 4;
/** CJK 字符 token 系数 (≈ char/1.67) */
const CJK_TOKENS_PER_CHAR = 0.6;

/** CJK 类字符判定: 表意文字 + 假名 + 谚文 + CJK 标点/全角形式 */
function isCjkCharCode(c: number): boolean {
  return (
    (c >= 0x3000 && c <= 0x30ff)    // CJK 标点 + 平假名 + 片假名
    || (c >= 0x3400 && c <= 0x9fff) // CJK 扩展 A + 基本区统一表意文字
    || (c >= 0xac00 && c <= 0xd7af) // 谚文音节
    || (c >= 0xf900 && c <= 0xfaff) // CJK 兼容表意文字
    || (c >= 0xff00 && c <= 0xffef) // 全角/半角形式 (，。！等全角标点)
  );
}

/** 分字符类估算 — CJK 按 0.6 token/字, 其余按 char/4, 混合文本分段累加 */
export function estimateTokens(text: string | null | undefined): number {
  if (!text) return 0;
  const s = String(text);
  let cjkCount = 0;
  for (let i = 0; i < s.length; i++) {
    if (isCjkCharCode(s.charCodeAt(i))) cjkCount++;
  }
  const otherCount = s.length - cjkCount;
  return Math.ceil(cjkCount * CJK_TOKENS_PER_CHAR + otherCount / ASCII_BYTES_PER_TOKEN);
}

export function estimateTokensRaw(text: string | null | undefined): number {
  if (!text) return 0;
  return Math.ceil(String(text).length / ASCII_BYTES_PER_TOKEN);
}
