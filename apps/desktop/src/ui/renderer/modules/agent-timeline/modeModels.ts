const CLOUD_PREFIX = 'neox-cloud';

/** 云端模型 (订阅 neox-cloud / 按量 neox-cloud-payg) 的 id 是「provider:模型」 */
export function isSubscriptionModelId(id: string | undefined | null): boolean {
  return !!id && id.startsWith(CLOUD_PREFIX) && id.includes(':');
}

const bareId = (id: string) => id.slice(id.indexOf(':') + 1);

export function filterModelsForMode<T extends { id: string }>(models: readonly T[], allowedIds: readonly string[] | undefined): T[] {
  if (!allowedIds?.length) return [...models];
  const allow = new Set(allowedIds);
  return models.filter((m) => !isSubscriptionModelId(m.id) || allow.has(bareId(m.id)));
}
