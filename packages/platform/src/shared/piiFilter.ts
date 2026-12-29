
export type RedactionKind =
  | 'private-key'
  | 'anthropic-key'
  | 'openai-key'
  | 'deepseek-key'
  | 'google-key'
  | 'github-token'
  | 'aws-key'
  | 'cn-id'
  | 'bank-card'
  | 'bearer'
  | 'api-key'
  | 'password';

export const REDACTION_LABELS: Record<RedactionKind, { zh: string; en: string }> = {
  'private-key': { zh: '私钥', en: 'private key' },
  'anthropic-key': { zh: 'Anthropic Key', en: 'Anthropic key' },
  'openai-key': { zh: 'OpenAI Key', en: 'OpenAI key' },
  'deepseek-key': { zh: 'DeepSeek Key', en: 'DeepSeek key' },
  'google-key': { zh: 'Google Key', en: 'Google key' },
  'github-token': { zh: 'GitHub Token', en: 'GitHub token' },
  'aws-key': { zh: 'AWS 密钥', en: 'AWS key' },
  'cn-id': { zh: '身份证号', en: 'ID number' },
  'bank-card': { zh: '银行卡号', en: 'bank card number' },
  bearer: { zh: 'Bearer Token', en: 'bearer token' },
  'api-key': { zh: 'API Key', en: 'API key' },
  password: { zh: '密码', en: 'password' },
};

export interface SanitizeResult {
  output: string;
  /** 抹掉的种类 (去重, 按首次出现顺序) */
  redactions: RedactionKind[];
  /** 一共抹了几处 */
  count: number;
}

const REDACTED = '<REDACTED>';

/** 替换函数返回 null = 这一处不算 (校验没过 / 已经抹过), 原样保留 */
type Replacer = (match: string, ...groups: string[]) => string | null;

interface PiiRule {
  kind: RedactionKind;
  regex: RegExp;
  replacer: Replacer;
}

const whole: Replacer = () => REDACTED;
/** 保留第一组 (键名 / 前缀), 值换掉; 值已经是 <REDACTED> 的不重复计 */
const keepPrefix: Replacer = (_m, prefix, value) =>
  (value ?? '').startsWith(REDACTED) ? null : `${prefix}${REDACTED}`;

/** 身份证号校验位 (GB 11643, ISO 7064 MOD 11-2) */
export function isValidCnId(id: string): boolean {
  if (!/^\d{17}[\dXx]$/.test(id)) return false;
  const w = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
  const codes = '10X98765432';
  let sum = 0;
  for (let i = 0; i < 17; i++) sum += Number(id[i]) * w[i];
  return codes[sum % 11] === id[17].toUpperCase();
}

/** Luhn 校验 */
export function luhnValid(digits: string): boolean {
  let sum = 0;
  let dbl = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (d < 0 || d > 9) return false;
    if (dbl) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
    dbl = !dbl;
  }
  return sum % 10 === 0;
}

function isLikelyBankCard(raw: string): boolean {
  const digits = raw.replace(/[ -]/g, '');
  if (digits.length < 15 || digits.length > 19) return false;
  /* 卡组织号段首位: 2 (Mastercard 2 系) / 3 (Amex·JCB) / 4 (Visa) / 5 (Mastercard) / 6 (银联·Discover) */
  if (!/^[2-6]/.test(digits)) return false;
  if (/^(\d)\1+$/.test(digits)) return false;
  /* 有分隔符时必须是规整的 4 位一组 (最后一组可短), 不认 "1-23-4567…" 这种 */
  if (/[ -]/.test(raw) && !/^\d{4}(?:[ -]\d{4})*(?:[ -]\d{1,4})?$/.test(raw)) return false;
  if (digits.length === 18 && isValidCnId(digits)) return false; /* 身份证另算 */
  return luhnValid(digits);
}

const PII_RULES: PiiRule[] = [
  /* ── 整块 ── */
  {
    kind: 'private-key',
    regex: /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?-----END (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/g,
    replacer: whole,
  },
  /* ── 各家 key 格式 (先具体后笼统) ── */
  { kind: 'anthropic-key', regex: /\bsk-ant-(?:api|admin|oat|sid)\d{2}-[A-Za-z0-9_-]{20,}/g, replacer: whole },
  { kind: 'openai-key', regex: /\bsk-(?:proj|svcacct|admin|None)-[A-Za-z0-9_-]{20,}/g, replacer: whole },
  /* DeepSeek: sk- + 32 位十六进制 */
  { kind: 'deepseek-key', regex: /\bsk-[0-9a-f]{32}\b/g, replacer: whole },
  /* OpenAI 旧格式 + 各家兼容中转 (sk-xxxx…): 原规则, 允许 key 体内出现 -/_ (sk-proj-xxx-yyy 那类) */
  { kind: 'openai-key', regex: /\bsk-[A-Za-z0-9][A-Za-z0-9_-]{11,}/g, replacer: whole },
  { kind: 'google-key', regex: /\bAIza[0-9A-Za-z_-]{35}\b/g, replacer: whole },
  { kind: 'google-key', regex: /\bya29\.[0-9A-Za-z_-]{20,}/g, replacer: whole },
  { kind: 'google-key', regex: /\bGOCSPX-[A-Za-z0-9_-]{20,}/g, replacer: whole },
  { kind: 'github-token', regex: /\bgithub_pat_[A-Za-z0-9_]{22,}/g, replacer: whole },
  { kind: 'github-token', regex: /\bgh[pousr]_[A-Za-z0-9]{30,}\b/g, replacer: whole },
  { kind: 'aws-key', regex: /\b(?:AKIA|ASIA|ABIA|ACCA)[0-9A-Z]{16}\b/g, replacer: whole },
  {
    kind: 'aws-key',
    regex: /(aws_?secret_?access_?key["']?\s*[:=]\s*["']?)([A-Za-z0-9/+=]{40})/gi,
    replacer: keepPrefix,
  },
  /* ── 证件 / 卡号 (必须过校验) ── */
  {
    kind: 'cn-id',
    regex: /(?<![0-9A-Za-z])[1-9]\d{5}(?:18|19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?![0-9A-Za-z])/g,
    replacer: (m) => (isValidCnId(m) ? REDACTED : null),
  },
  {
    kind: 'bank-card',
    regex: /(?<![\d.-])\d{4}(?:[ -]?\d){11,15}(?![\d.-])/g,
    replacer: (m) => (isLikelyBankCard(m) ? REDACTED : null),
  },
  /* ── 原有的笼统规则 ── */
  { kind: 'password', regex: /(DB_PASSWORD\s*=\s*)([^\s]+)/gi, replacer: keepPrefix },
  { kind: 'api-key', regex: /([A-Z0-9_]*(?:SECRET|TOKEN|KEY)\s*=\s*)([^\s]+)/g, replacer: keepPrefix },
  { kind: 'password', regex: /(password=)([^&\s]+)/gi, replacer: keepPrefix },
  { kind: 'bearer', regex: /(Bearer\s+)([A-Za-z0-9\-._~+/]+=*)/gi, replacer: keepPrefix },
  {
    kind: 'password',
    regex: /((?:["']?)(?:[A-Za-z0-9]+[_-])*(?:password|passwd|pwd|secret|token|api[_-]?key)\b(?:["']?)\s*[:=]\s*)(["']?)([^"'\r\n]+)(\2?)/gi,
    replacer: (_m, prefix, quote, value, closing) => {
      if ((value ?? '').trim().startsWith(REDACTED)) return null;
      return `${prefix}${quote || ''}${REDACTED}${closing || ''}`;
    },
  },
];

export function sanitizePrompt(input: string): SanitizeResult {
  let output = input;
  const kinds: RedactionKind[] = [];
  let count = 0;

  for (const rule of PII_RULES) {
    rule.regex.lastIndex = 0;
    if (!rule.regex.test(output)) { rule.regex.lastIndex = 0; continue; }
    rule.regex.lastIndex = 0;
    output = output.replace(rule.regex, (...args: unknown[]) => {
      /* replace 回调参数: match, 各分组..., offset, whole[, groups] —— 只把分组交给规则 */
      const match = args[0] as string;
      const tailLen = typeof args[args.length - 1] === 'object' ? 3 : 2;
      const groups = args.slice(1, args.length - tailLen).map((g) => (g == null ? '' : String(g)));
      if (match.startsWith(REDACTED)) return match;
      const replaced = rule.replacer(match, ...groups);
      if (replaced == null) return match;
      count += 1;
      if (!kinds.includes(rule.kind)) kinds.push(rule.kind);
      return replaced;
    });
  }

  return { output, redactions: kinds, count };
}

/** 「已隐藏 N 处」旁边 ⓘ / 提示里用的种类名 */
export function redactionLabels(kinds: readonly string[], zh: boolean): string[] {
  return kinds.map((k) => {
    const l = REDACTION_LABELS[k as RedactionKind];
    return l ? (zh ? l.zh : l.en) : k;
  });
}
