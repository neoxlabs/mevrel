import { randomUUID } from 'crypto';
import { ErrorCategory } from '../types/errors.js';
import { headerSafeSessionId } from '../utils/headerSafeSessionId.js';
import {
  effectiveAnthropicUserId,
  effectiveSessionAffinityId,
  rotateSessionAffinity,
} from './sessionAffinity.js';

const sessionOf = new WeakMap<object, string>();

/** 构造 provider 时记下原始会话 id; 单发调用 (测试 / 标题生成…) 没有会话 id 就给这个实例一个固定的 */
export function rememberAnthropicSession(provider: object, config: { sessionId?: unknown }): void {
  const sid = typeof config.sessionId === 'string' && config.sessionId.trim()
    ? config.sessionId.trim()
    : `neox-${randomUUID()}`;
  sessionOf.set(provider, sid);
}

export function anthropicSessionHeaders(provider: object): Record<string, string> {
  const sid = effectiveSessionAffinityId(sessionOf.get(provider));
  return sid ? { session_id: headerSafeSessionId(sid) } : {};
}

export function anthropicEffectiveUserId(provider: object, baseUserId: string): string {
  return effectiveAnthropicUserId(baseUserId, sessionOf.get(provider));
}

export function rotateAnthropicSessionOnRateLimit(
  provider: object,
  classifiedError: { category?: string },
): boolean {
  if (classifiedError.category !== ErrorCategory.RETRYABLE_RATE_LIMIT) return false;
  const sid = sessionOf.get(provider);
  if (!sid) return false;
  rotateSessionAffinity(sid);
  return true;
}
