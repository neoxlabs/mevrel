/**
 * modelPickerPolicy — 不同模式 × 不同套餐下，模型选择器的统一显示与交互策略
 *
 * 设计目标:
 * 1. 模式与套餐清晰联动：
 *    - 当前模式未包含在订阅套餐内时（例如套餐不含 Code 却切到 Code），
 *      云端模型来源（订阅 / 按量 / 限时活动）清楚标注「未开通」且二级列表项置灰不可选，
 *      同时给出升级入口，不让用户点进一个发不出去的云端模型。
 *    - 编码模式 (code) 未包含在套餐内时，BYOK (自定义接口) 始终显示且完全可用，不阻断自带 Key。
 * 2. 设置跳转绝不跳进隐藏页：
 *    - 仅 Code 模式有「模型设置」(modelprofile)；Work / Pilot 的底部入口与「套餐与模型」
 *      统一跳到可见的「订阅与账单」(subscription)，未登录且允许服务商页时跳「providers」。
 * 3. BYOK 兜底列表绝不把按量云端模型 (neox-cloud-payg) 混进 BYOK。
 */
import { isNeoxCloudProviderId } from '../../../shared/neoxCloud';

export type ModelPickerSourceKind = 'subscription' | 'byok' | 'platform' | 'promo';
export type ModelPickerSettingsTab = 'modelprofile' | 'providers' | 'subscription';

export interface ModelPickerPolicyInput {
  mode: string | undefined;
  isAuthenticated: boolean;
  modeEntitled: boolean | undefined;
  entitlementsSettled: boolean;
  subscriptionCount: number;
  byokCount: number;
  currentKind: ModelPickerSourceKind | null;
  hasModelProfileTab: boolean;
  hasProvidersTab: boolean;
  isZh: boolean;
}

export interface ModelPickerPolicy {
  /** 当前模式是否禁止使用云端套餐/按量/活动模型 */
  cloudLockedForMode: boolean;
  /** 是否在二级菜单显示模式权限提示条 (CapabilityGate) */
  showModeGateInSubmenu: (submenu: ModelPickerSourceKind) => boolean;
  /** 二级菜单里某个来源的模型是否应置灰禁选 */
  isSubmenuLockedByMode: (submenu: ModelPickerSourceKind) => boolean;
  /** 一级菜单中「订阅」行的状态徽标 */
  subscriptionLockBadge: string | null;
  /** 一级菜单是否展示 BYOK / 自定义接口行 */
  showByokRow: boolean;
  /** 一级菜单底部设置链接：文案 + 真实可见的目标 tab */
  footerSettings: { label: string; tab: ModelPickerSettingsTab } | null;
  /** 二级菜单顶部「当前套餐」右侧跳转：文案 + 真实可见的目标 tab */
  planLink: { label: string; tab: ModelPickerSettingsTab };
  /** 二级菜单「按量模型」为空时的说明文案 (避免无模型时一直写“正在获取…”) */
  platformEmptyText: (loading: boolean) => string;
  /** 某来源的二级菜单中显示的模式说明微注 (套餐不含当前模式时) */
  modeScopeNote: (submenu: ModelPickerSourceKind, hasModeModelFilter: boolean) => string | null;
}

export function resolveModelPickerPolicy(input: ModelPickerPolicyInput): ModelPickerPolicy {
  const {
    mode, isAuthenticated, modeEntitled, entitlementsSettled,
    hasModelProfileTab, hasProvidersTab, isZh,
  } = input;
  const isCode = mode === 'code';
  const cloudLockedForMode = isAuthenticated && entitlementsSettled && !!mode && modeEntitled === false;

  const isCloudSubmenu = (s: ModelPickerSourceKind) => s === 'subscription' || s === 'platform' || s === 'promo';

  const subscriptionLockBadge = cloudLockedForMode
    ? (isZh ? '本模式未开通' : 'Not in plan')
    : null;

  /* BYOK 行始终可见（尤其在 Code 未开通时，BYOK 是用户唯一可用的发消息来源） */
  const showByokRow = true;

  /* 底部设置跳转：按当前模式真实可见的 tab 分派，绝不把用户带去被白名单藏掉的 modelprofile / providers */
  const footerSettings: { label: string; tab: ModelPickerSettingsTab } | null = hasModelProfileTab
    ? { label: isZh ? '模型设置 →' : 'Model settings →', tab: 'modelprofile' }
    : isAuthenticated
      ? { label: isZh ? '查看套餐 →' : 'Plan & quota →', tab: 'subscription' }
      : hasProvidersTab
        ? { label: isZh ? 'API 服务商 →' : 'API providers →', tab: 'providers' }
        : null;

  /* 二级列表顶部「当前套餐」右侧链接：始终指向可见的订阅/模型页 */
  const planLink: { label: string; tab: ModelPickerSettingsTab } = cloudLockedForMode
    ? { label: isZh ? '升级套餐 →' : 'Upgrade →', tab: 'subscription' }
    : hasModelProfileTab
      ? { label: isZh ? '套餐与模型 →' : 'Plan & models →', tab: 'modelprofile' }
      : { label: isZh ? '查看套餐 →' : 'View plan →', tab: 'subscription' };

  return {
    cloudLockedForMode,
    showModeGateInSubmenu: (submenu) => cloudLockedForMode && isCloudSubmenu(submenu),
    isSubmenuLockedByMode: (submenu) => cloudLockedForMode && isCloudSubmenu(submenu),
    subscriptionLockBadge,
    showByokRow,
    footerSettings,
    planLink,
    platformEmptyText: (loading) => {
      if (loading) return isZh ? '正在获取按量模型…' : 'Loading pay-as-you-go models…';
      return isZh ? '暂无可用按量模型' : 'No pay-as-you-go models available';
    },
    modeScopeNote: (submenu) => {
      if (cloudLockedForMode && isCode && isCloudSubmenu(submenu)) {
        return isZh
          ? '当前套餐不含编码模式，云端模型暂不可用；可切到 BYOK 使用自有接口'
          : 'Cloud models are unavailable in Code on your current plan — switch to BYOK to continue';
      }
      return null;
    },
  };
}

/** 从普通模型列表里挑出纯非云端 BYOK 模型（绝不把 neox-cloud-payg 混进 BYOK 兜底列表） */
export function filterPureByokModels<T extends { providerId?: string; isAutoRouted?: boolean }>(models: readonly T[]): T[] {
  return models.filter((m) => !m.isAutoRouted && !isNeoxCloudProviderId(m.providerId ?? ''));
}

/** 限时活动模型 (id 以 -event 结尾): 菜单里单独一组, 先扣活动金 */
export const isActivityPickerModel = (m: { name?: string; id?: string }): boolean =>
  /-event$/.test(m.name ?? '') || /-event$/.test(m.id ?? '');

const normalizePickerModelKey = (value?: string): string =>
  (value ?? '').replace(/-\d{8,}$/, '').trim().toLowerCase();

export const pickerModelIdentityKey = (model: { id: string; name?: string }): string => {
  if (model.name && model.name !== 'auto') return normalizePickerModelKey(model.name);
  const sep = model.id?.indexOf(':') ?? -1;
  return normalizePickerModelKey(sep >= 0 ? (model.id.slice(sep + 1) || model.name || model.id) : (model.id || model.name || ''));
};

export const scrollActivePickerModelIntoView = (menu: HTMLDivElement | null): void => {
  if (!menu) return;
  const activeItem = menu.querySelector<HTMLElement>('.atl-model__item.is-active');
  if (!activeItem) return;
  const menuRect = menu.getBoundingClientRect();
  const itemRect = activeItem.getBoundingClientRect();
  menu.scrollTop = Math.max(0, menu.scrollTop + itemRect.top - menuRect.top - ((menu.clientHeight - activeItem.offsetHeight) / 2));
};

/** 已知支持思考/推理档位的模型族兜底 (IPC schema 尚未返回时使用) */
export function fallbackModelHasEffort(modelName: string): boolean {
  const n = (modelName || '').toLowerCase();
  if (/claude-opus-4|claude-opus-5|claude-fable-5|claude-haiku-5/.test(n)) return true;
  if (/\bgpt\b.*[56]|^o\d|codex/.test(n)) return true;
  if (/gemini-[34]/.test(n)) return true;
  if (/grok-4/.test(n)) return true;
  if (/kimi-k3|qwen3\.|qwen4|mimo-v2\.6|glm-5/.test(n)) return true;
  if (/deepseek-v4|deepseek-r1|deepseek-reasoner/.test(n)) return true;
  return false;
}
