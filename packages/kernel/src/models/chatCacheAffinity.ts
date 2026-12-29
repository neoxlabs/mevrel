
import { effectiveSessionAffinityId } from './sessionAffinity.js';

export function applyChatCacheAffinity(
  payload: { prompt_cache_key?: string; user?: string },
  sessionId: string | undefined,
  modelSupportsPromptCacheKey: boolean,
): void {
  const affinityId = effectiveSessionAffinityId(sessionId);
  if (!affinityId) return;
  if (process.env.NEOX_DISABLE_PROMPT_CACHE_KEY !== '1' && modelSupportsPromptCacheKey) {
    payload.prompt_cache_key = affinityId;
  }
  if (process.env.NEOX_DISABLE_USER_AFFINITY !== '1') {
    payload.user = affinityId;
  }
}
