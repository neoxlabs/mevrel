export type ByokFailure = 'key' | 'quota' | 'network';

/** 纯函数 (单测测这个): 错误码 + 原文 → 哪一类; 认不出返回 null (照常显示) */
export function classifyByokFailure(code: string | null | undefined, message: string | null | undefined): ByokFailure | null {
  const c = String(code ?? '').toLowerCase();
  if (c === 'empty_response' || c === 'turn_failed' || c === 'timeline_turn_without_events') return null;
  const m = String(message ?? '').toLowerCase();
  /* 额度排在鉴权前面: 有的服务商余额不足回 403 */
  if (c.startsWith('quota.') || c === 'insufficient_quota' || c === 'http_402' || c.includes('balance')
    || /insufficient[ _-]?(quota|balance|credit|funds)|(quota|balance|credit)[^.]{0,20}(exceeded|exhausted|used up|depleted|insufficient|not enough)|exceeded[^.]{0,20}quota|billing hard limit|余额不足|额度(已)?用(完|尽)|\b402\b/.test(m)) {
    return 'quota';
  }
  if ((c.startsWith('auth.') && c !== 'auth.anonymous.invalid_key') || c === 'http_401' || c === 'http_403' || c === 'unauthorized'
    || /invalid[ _-]?(api[ _-]?)?key|incorrect api key|api key (is )?(invalid|not valid|missing)|unauthori[sz]ed|authentication (failed|error)|permission denied|\b401\b|\b403\b|无效的?\s*(api\s*)?key|鉴权失败|认证失败/.test(m)) {
    return 'key';
  }
  if (c.startsWith('network') || c === 'timeout' || c === 'etimedout' || c === 'enotfound' || c === 'econnrefused' || c === 'econnreset'
    || /enotfound|econnrefused|econnreset|etimedout|getaddrinfo|fetch failed|socket hang up|network (error|is unreachable)|proxy|tunneling socket|certificate|self[- ]signed|tls|connect timeout|连接(超时|失败|被拒)|网络/.test(m)) {
    return 'network';
  }
  return null;
}

export function byokFailureText(kind: ByokFailure, zh: boolean): string {
  if (kind === 'key') return zh ? 'API Key 无效，去设置里检查' : 'This API key is invalid — check it in Settings';
  if (kind === 'quota') return zh ? '这个 Key 的额度用完了' : 'This API key is out of credit';
  return zh ? '连不上这个服务商，检查网络或代理' : "Can't reach this provider — check your network or proxy";
}

/** 当前模型是不是自带 Key 的 (订阅模型走网关, providerId = neox-cloud) */
export function isByokModel(m: { providerId?: string | null } | null | undefined): boolean {
  return !!m?.providerId && m.providerId !== 'neox-cloud';
}

export function openProvidersSettings(): void {
  try { localStorage.setItem('neox-settings-initial-tab', 'providers'); } catch { /* ignore */ }
  try { window.dispatchEvent(new CustomEvent('neox:open-settings', { detail: { tab: 'providers' } })); } catch { /* ignore */ }
}

export function openModelPicker(): void {
  try { window.dispatchEvent(new CustomEvent('neox:open-model-picker', { detail: { from: 'byok-quota' } })); } catch { /* ignore */ }
}
