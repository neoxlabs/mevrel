import { createHash } from 'crypto';
import { ErrorCategory } from '../types/errors.js';
import { headerSafeSessionId } from '../utils/headerSafeSessionId.js';

const MAX_ROTATION_ENTRIES = 2000;
const rotationEpochs = new Map<string, number>();

/** 返回该会话当前的 429 轮换代数（未触发过 429 为 0）。 */
export function getSessionAffinityEpoch(baseSessionId: string | undefined): number {
  if (!baseSessionId) return 0;
  return rotationEpochs.get(baseSessionId) ?? 0;
}

/**
 * 计算对外发送的会话亲和 ID。
 * - epoch === 0：原样返回 baseSessionId（与历史行为逐字节一致，零缓存回归）。
 * - epoch > 0：追加 `-r<epoch>`，保持 ASCII / header-safe 且非空（满足 opencode 必填校验）。
 */
export function effectiveSessionAffinityId(baseSessionId: string | undefined): string | undefined {
  if (!baseSessionId) return undefined;
  const epoch = rotationEpochs.get(baseSessionId) ?? 0;
  if (epoch <= 0) return baseSessionId;
  return `${baseSessionId}-r${epoch}`;
}

/**
 * 在遇到 429 限流时递增该会话的亲和代数，使下一次重试与后续轮次立即脱离被限流的上游粘性节点。
 */
export function rotateSessionAffinity(baseSessionId: string | undefined): string | undefined {
  if (!baseSessionId) return undefined;
  const next = (rotationEpochs.get(baseSessionId) ?? 0) + 1;
  rotationEpochs.delete(baseSessionId);
  rotationEpochs.set(baseSessionId, next);
  if (rotationEpochs.size > MAX_ROTATION_ENTRIES) {
    const oldest = rotationEpochs.keys().next().value;
    if (oldest !== undefined) rotationEpochs.delete(oldest);
  }
  return `${baseSessionId}-r${next}`;
}

/** 构造 OpenAI 兼容端点每请求头 (`session_id` / `conversation_id`)，自动反映 429 轮换代数。 */
export function openaiSessionHeaders(baseSessionId: string | undefined): Record<string, string> {
  const effective = effectiveSessionAffinityId(baseSessionId);
  if (!effective) return {};
  const safe = headerSafeSessionId(effective);
  return {
    session_id: safe,
    conversation_id: safe,
  };
}

/** 从 (seed, epoch) 确定性派生合法 UUID v4，保证同一 epoch 内所有轮次复用同一粘性键以重建缓存。 */
function deriveRotatedUuid(seed: string, epoch: number): string {
  const h = createHash('sha256').update(`${seed}:neox-rl-r${epoch}`).digest('hex');
  const ver = `4${h.slice(13, 16)}`;
  const variantNibble = ((parseInt(h.slice(16, 17), 16) & 0x3) | 0x8).toString(16);
  const clk = `${variantNibble}${h.slice(17, 20)}`;
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${ver}-${clk}-${h.slice(20, 32)}`;
}

/**
 * 计算 Anthropic `metadata.user_id`：
 * - 未触发 429 (epoch === 0)：原样返回 baseUserId。
 * - 已轮换 (epoch > 0)：保持代理 123 字符 (`user_<64hex>_account__session_<uuid>`) 或官方短格式
 *   (`user_<32hex>_session_<8hex>`) 长度与结构不变，只替换 session 后缀。
 */
export function effectiveAnthropicUserId(baseUserId: string, baseSessionId?: string): string {
  const epoch = getSessionAffinityEpoch(baseSessionId);
  if (epoch <= 0 || !baseUserId) return baseUserId;

  const seed = baseSessionId || baseUserId;
  const uuid = deriveRotatedUuid(seed, epoch);

  const proxyMatch = baseUserId.match(/^(user_[0-9a-f]+_account__session_)[0-9a-f-]+$/i);
  if (proxyMatch) {
    return `${proxyMatch[1]}${uuid}`;
  }

  const officialMatch = baseUserId.match(/^(user_[0-9a-f]+_session_)[0-9a-f-]+$/i);
  if (officialMatch) {
    return `${officialMatch[1]}${uuid.replace(/-/g, '').slice(0, 8)}`;
  }

  const suffix = `-r${epoch}`;
  const maxBase = Math.max(1, 64 - suffix.length);
  return `${baseUserId.slice(0, maxBase)}${suffix}`;
}

/** 仅用于单测重置全局轮换表。 */
export function resetSessionAffinityRotations(): void {
  rotationEpochs.clear();
}

// ============================================================================
// TPM 429 检测与恢复压缩目标计算
// ============================================================================

const TPM_RATE_LIMIT_PATTERNS: RegExp[] = [
  /request\s+too\s+large.*(?:tokens?\s*per\s*min|\btpm\b|limit)/i,
  /exceed.*(?:rate\s*limit|limit).*input\s+tokens?\s*per\s*min/i,
  /\b(?:input\s+)?tokens?\s*per\s*min(?:ute)?\b.*(?:exceed|limit|too\s*large)/i,
  /(?:exceed|limit|too\s*large).*\b(?:input\s+)?tokens?\s*per\s*min(?:ute)?\b/i,
  /\b(?:i|o)?tpm\b.*(?:exceed|limit|too\s*large)|(?:exceed|limit|too\s*large).*\b(?:i|o)?tpm\b/i,
  /token\s*rate\s*limit.*exceed|exceed.*token\s*rate\s*limit/i,
];

/**
 * 判断一次 429 / RETRYABLE_RATE_LIMIT 是否属于“单次请求 token 数超过 TPM 上限”。
 * 普通 RPM / 并发 429 返回 false，不会误伤前缀缓存。
 */
export function isTpmRateLimitError(classifiedError: {
  category?: string;
  code?: string;
  message?: string;
}): boolean {
  const isRateLimit =
    classifiedError.category === ErrorCategory.RETRYABLE_RATE_LIMIT
    || classifiedError.code === 'HTTP_429'
    || classifiedError.code === 'quota.rate_limited';
  if (!isRateLimit) return false;
  const msg = classifiedError.message || '';
  if (!msg) return false;
  return TPM_RATE_LIMIT_PATTERNS.some((re) => re.test(msg));
}

/** 统一判断“上下文超窗”或“单次请求超 TPM 429”，触发 runner 的恢复压缩。 */
export function isPromptOrTpmTooLongError(classifiedError: {
  category?: string;
  code?: string;
  message?: string;
}): boolean {
  if (classifiedError.category === ErrorCategory.FATAL_CONTEXT) return true;
  const lower = (classifiedError.message || '').toLowerCase();
  if (
    lower.includes('prompt is too long')
    || lower.includes('context length exceeded')
    || lower.includes('maximum context length')
  ) {
    return true;
  }
  return isTpmRateLimitError(classifiedError);
}

/** 从 TPM 429 原文中解析上游标明的每分钟 token 上限（解析不到返回 null）。 */
export function extractTpmLimitFromMessage(message: string | undefined): number | null {
  if (!message) return null;
  const patterns: RegExp[] = [
    /rate\s*limit\s*of\s*([\d,]+)\s*(?:input\s*)?tokens?\s*per\s*min/i,
    /(?:tokens?\s*per\s*min(?:\s*\(tpm\))?|tpm)\s*[:：]?\s*limit\s*([\d,]+)/i,
    /limit\s*[:：]?\s*([\d,]+)\s*(?:,\s*requested\s*[\d,]+|\s*(?:input\s*)?tokens?\s*per\s*min)/i,
  ];
  for (const re of patterns) {
    const m = message.match(re);
    if (!m?.[1]) continue;
    const parsed = Number(m[1].replace(/,/g, ''));
    if (Number.isFinite(parsed) && parsed >= 1000) return parsed;
  }
  return null;
}

/**
 * 计算恢复压缩目标 token 数：
 * - 普通 context 溢出：沿用 0.55 → 0.40 → 0.25 × maxInputTokens。
 * - TPM 429：若上游报错含明确 TPM 数值，压到该数值的 0.60 → 0.45 → 0.30；否则按当前上下文的
 *   0.50 → 0.35 → 0.25 收缩，避免 200K 窗口下的 60K 会话撞 30K TPM 时被判“已低于 110K 无需压缩”。
 */
export function computeRecoveryCompactTarget(params: {
  classifiedError: { category?: string; code?: string; message?: string };
  maxInputTokens: number;
  currentTokensEstimate: number;
  recoveryAttempt: number;
}): number {
  const { classifiedError, maxInputTokens, currentTokensEstimate, recoveryAttempt } = params;
  const baseRatio = Math.max(0.25, 0.55 - (recoveryAttempt - 1) * 0.15);
  const windowTarget = Math.floor(maxInputTokens * baseRatio);

  if (!isTpmRateLimitError(classifiedError)) {
    return windowTarget;
  }

  const tpmLimit = extractTpmLimitFromMessage(classifiedError.message);
  if (tpmLimit !== null) {
    const tpmRatio = Math.max(0.30, 0.60 - (recoveryAttempt - 1) * 0.15);
    return Math.max(2000, Math.min(windowTarget, Math.floor(tpmLimit * tpmRatio)));
  }

  if (currentTokensEstimate > 4000) {
    const shrinkRatio = Math.max(0.25, 0.50 - (recoveryAttempt - 1) * 0.15);
    return Math.max(2000, Math.min(windowTarget, Math.floor(currentTokensEstimate * shrinkRatio)));
  }

  return windowTarget;
}

// ============================================================================
// OpenAI Responses API 跨账号/跨中转 encrypted_content 400 自动剥离恢复
// ============================================================================

/**
 * 判断一次 Responses API 400 是否由历史 `reasoning.encrypted_content` 校验失败引起
 * （跨服务商切换模型、或 429 粘性轮换到另一个上游 OpenAI 账号后，旧账号加密的 blob 无法被新账号解密）。
 */
export function isInvalidEncryptedContentError(
  status: number | undefined,
  message: string | undefined,
): boolean {
  if (status !== 400 || !message) return false;
  return /encrypted_content|encrypted\s+content.*(?:could not be verified|invalid|decrypt)|invalid.*encrypted/i.test(message);
}

/** 从 Responses API payload.input 中剥离带 encrypted_content 的历史 reasoning item，返回剥离条数。 */
export function stripEncryptedReasoningFromResponsesPayload(
  payload: { input?: unknown[] },
): number {
  if (!Array.isArray(payload.input)) return 0;
  let removed = 0;
  payload.input = payload.input.filter((item: any) => {
    if (item && item.type === 'reasoning' && item.encrypted_content) {
      removed++;
      return false;
    }
    return true;
  });
  return removed;
}
