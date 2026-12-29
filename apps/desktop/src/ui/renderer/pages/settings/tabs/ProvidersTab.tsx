import React, { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useSettingsContext } from '../SettingsContext';
import { isByokPinned, setByokPinned, useByokPinned, useByokPickerPrefsVersion } from '../../../state/byokPickerPrefs';
import { PROVIDER_EDIT_EVENT, takeProviderEditIntent } from '../../../state/providerEditIntent';
import { ProviderBrandIcon, inferProviderBrand, type ProviderBrand } from '../../../modules/agent-timeline/ProviderBrandIcon';
import { NEOX_CLOUD_PROVIDER_ID } from '../../../../shared/neoxCloud';
import { ProviderEditForm } from './ProviderEditForm';
import { CustomSelect } from '../../../components/CustomSelect';
import { NeoxIllus } from '../../../media/illus';
import { cleanPastedSecret } from '../utils/detectApiKey';
import { dispatchOpFailedFromError } from '../../../components/notifyEvents';
import { defaultIsZh } from '../../../hooks/useI18n';
import { detectEndpoint, formatOfProtocol } from '../utils/endpointDetect';
import { PageTitle, Segmented } from '../../../components/settings-base';
import {
  isProviderHealthCheckSkipped,
  setProviderHealthCheckSkipped,
  useProviderHealthPrefsVersion,
} from '../providerHealthPrefs';

/* ============================================================
 * ProvidersTab V2 — API 服务商 (设计图驱动)
 *
 *   - 顶部: 标题 + 自动测速 toggle + 检测频率 popover + 添加服务商
 *   - 3 张统计卡: 已配置 / 健康可用 / 异常告警 (从 healthMap 实时聚合)
 *   - 2 列 grid: 每张卡含 sparkline + 延迟 + 成功率 + URL + 模型 chips
 *   - 底部 hint
 *
 *   后端能力都齐: window.neox.checkProviderHealth / health-data 持久化 / 自动测速 / 频率持久化.
 *   UI 只是把已有 SettingsContext 暴露的 handler 换装到设计图.
 * ============================================================ */

type HealthHistoryEntry = {
  status: string;
  latency: number;
  timestamp: number;
  error?: string;
  httpStatus?: number;
  model?: string;
};

type AnyHealth = {
  /** 未测过时缺席 —— 不得兜底成 'offline' (见 resolveHealthKind 注释) */
  current?: 'excellent' | 'good' | 'poor' | 'offline' | 'error' | 'testing';
  latency?: number;
  history?: HealthHistoryEntry[];
};

/* 状态码 → 一句人话诊断. 已提到 ../utils/httpStatusHint 共用 —— "测试连接"那边也要用. */
import { httpStatusHint } from '../utils/httpStatusHint.js';

const fmtTime = (ts: number, zh: boolean): string => {
  try {
    return new Date(ts).toLocaleString(zh ? 'zh-CN' : 'en-US', {
      month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
  } catch { return String(ts); }
};

/* 'slow' = 连得上、请求成功, 只是慢 (providerHealthCheck: HTTP 2xx 且 latency >= 3000ms)。
 *
 * 这跟 'warn' 必须分开。老实现把 poor 归进 warn → 徽章显示「警告」+ 琥珀色,
 * 还计进首屏「异常告警」计数 —— 一个 3312ms / 成功率 100% 的服务商被标成警告,
 * 用户第一反应是"这个不能用了"。而它明明完全可用, 只是慢。
 * (旧 UI 本来就是对的: i18n 里一直有 health.slow「较慢」, 是新页面归错了类。) */
type StatusKind = 'ok' | 'slow' | 'warn' | 'err' | 'idle';

const statusKindOf = (cur?: string): StatusKind => {
  if (cur === 'excellent' || cur === 'good') return 'ok';
  if (cur === 'poor') return 'slow';
  if (cur === 'offline' || cur === 'error') return 'err';
  return 'idle';
};

/** 是否算「可用」—— 慢也算可用, 只有真连不上才不算。 */
const isUsableKind = (k: StatusKind): boolean => k === 'ok' || k === 'slow';

export const resolveHealthKind = (
  cur: string | undefined,
  opts?: { skipped?: boolean },
): StatusKind => (opts?.skipped ? 'idle' : statusKindOf(cur));

const statusLabel = (cur: string | undefined, zh: boolean): string => {
  if (cur === 'testing') return zh ? '检测中' : 'Testing';
  const k = statusKindOf(cur);
  if (k === 'ok')   return zh ? '健康' : 'Healthy';
  if (k === 'slow') return zh ? '较慢' : 'Slow';
  if (k === 'warn') return zh ? '警告' : 'Warning';
  if (k === 'err')  return zh ? '错误' : 'Error';
  return zh ? '未检测' : 'Not checked';
};

const providerRowBrand = (provider: { id: string; name: string; baseUrl?: string; models?: unknown[] }): ProviderBrand => {
  const byName = inferProviderBrand({ name: provider.name, id: provider.id });
  if (byName !== 'generic') return byName;
  const host = provider.baseUrl ? hostOf(provider.baseUrl).split('/')[0] : '';
  if (host) {
    const byHost = inferProviderBrand({ name: host });
    if (byHost !== 'generic') return byHost;
  }
  /* 网关自己的牌子: 服务商行才有意义 (模型图标那边不认, 见 inferProviderBrand 结尾) */
  const hay = `${provider.name} ${provider.id} ${host}`.toLowerCase();
  if (hay.includes('openrouter')) return 'openrouter';
  /* 12-12: 百炼 (阿里云) 上挂的是 DeepSeek 模型, 按模型多数票成了鲸鱼 —— 服务商行认平台, 用阿里 (通义) 的标 */
  if (/百炼|bailian|dashscope|aliyuncs|aliyun/.test(hay)) return 'qwen';
  if (/(^|[^a-z])opencode($|[^a-z])/.test(hay)) return 'opencode';
  const models = (provider.models ?? [])
    .map((m) => (typeof m === 'string' ? m : (m as { name?: string; id?: string })?.name ?? (m as { id?: string })?.id ?? ''))
    .filter(Boolean);
  const counts = new Map<ProviderBrand, number>();
  for (const m of models) {
    const b = inferProviderBrand({ id: m });
    if (b !== 'generic') counts.set(b, (counts.get(b) ?? 0) + 1);
  }
  let top: ProviderBrand = 'generic';
  let topN = 0;
  for (const [b, n] of counts) if (n > topN) { top = b; topN = n; }
  /* 至少两个模型才按「过半同一家」认: 中转网关 (如 A6) 只登记了一个 DeepSeek 模型就挂 DeepSeek 鲸鱼,
   * 跟下面真 DeepSeek 那行一模一样, 分不出谁是谁 (12-03 审计) */
  return models.length >= 2 && topN * 2 >= models.length ? top : 'generic';
};

/** 认不出厂牌时的通用图标: 一个接口插头, 跟品牌图标同尺寸, 不用字母 */
const GenericApiIcon: React.FC = () => (
  <span className="pv-row__glyph pv-row__glyph--api">
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M9 3v4M15 3v4" />
      <path d="M6 7h12v4a6 6 0 0 1-12 0V7Z" />
      <path d="M12 17v4" />
    </svg>
  </span>
);

/* ── UI 3.0 列表行的小工具 ── */
const isTestingRow = (h: AnyHealth): boolean => h.current === 'testing';

const protocolName = (protocol?: string): string => {
  const p = (protocol || '').toLowerCase();
  /* 12-11: 跟编辑页同一套说法 —— DeepSeek / 智谱 / 百炼这些都是 OpenAI Chat 的细分, 不在列表上各叫各的 */
  const f = formatOfProtocol(p);
  if (f === 'chat') return 'OpenAI Chat';
  if (f === 'responses') return 'OpenAI Responses';
  if (f === 'anthropic') return 'Anthropic';
  const known: Record<string, string> = {
    openai: 'OpenAI', anthropic: 'Anthropic', gemini: 'Gemini', glm: 'GLM', kimi: 'Kimi',
    deepseek: 'DeepSeek', doubao: 'Doubao', qwen: 'Qwen', 'openai-images': 'OpenAI Images',
  };
  return known[p] ?? (p ? p.charAt(0).toUpperCase() + p.slice(1) : '—');
};

const hostOf = (url: string): string => url.replace(/^https?:\/\//, '').replace(/\/+$/, '');

/** Key 打码: 留前 3 后 4, 中间圆点 */
const maskKey = (key?: string): string => {
  const k = (key || '').trim();
  if (!k) return '—';
  if (k.length <= 8) return '••••••••';
  return `${k.slice(0, 3)}••••••••${k.slice(-4)}`;
};

/** 状态列的小字形: 健康 ✓ / 较慢 ! / 出错 × / 检测中 转圈 / 未检测 ? */
const StatusGlyph: React.FC<{ kind: StatusKind | 'testing' }> = ({ kind }) => (
  <svg className="pv-glyph" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    {kind === 'testing'
      ? <path d="M8 2a6 6 0 1 0 6 6" />
      : <circle cx="8" cy="8" r="6" />}
    {kind === 'ok' && <path d="m5.5 8.2 1.7 1.7 3.3-3.6" />}
    {(kind === 'slow' || kind === 'warn') && <><path d="M8 5v3.5" /><path d="M8 11h.01" /></>}
    {kind === 'err' && <path d="m6 6 4 4m0-4-4 4" />}
    {kind === 'idle' && <path d="M6.6 6.3a1.5 1.5 0 1 1 1.9 1.5c-.3.1-.5.4-.5.7v.4M8 11h.01" />}
  </svg>
);

/* 6 小时窗口成功率 (仅 excellent/good/poor 算可用). */
const computeAvailability = (history: Array<{ status: string; timestamp: number }>): number | null => {
  if (!history?.length) return null;
  const since = Date.now() - 6 * 60 * 60 * 1000;
  const recent = history.filter(r => r.timestamp > since);
  if (!recent.length) return null;
  const ok = recent.filter(r => r.status === 'excellent' || r.status === 'good' || r.status === 'poor').length;
  return Math.round((ok / recent.length) * 100);
};

const ProvidersTab: React.FC = () => {
  const ctx = useSettingsContext();
  const zh = ctx.language === 'zh';
  const text = (cn: string, en: string) => (zh ? cn : en);
  const {
    providers, loading, healthMap,
    autoHealthCheckEnabled, handleAutoHealthCheckToggle,
    showHealthIntervalPopover, setShowHealthIntervalPopover,
    healthCheckIntervalMinutes, healthPopoverRef,
    formatHealthIntervalLabel, handleHealthIntervalChange,
    resetForm, setShowAddForm,
    openEditModal, handleSetDefault, handleDeleteProvider,
    cancelHealthCheck, checkProviderHealth,
    showAddForm, editingProvider,
    handleDeleteProviders,
  } = ctx;

  const [selecting, setSelecting] = useState(false);
  /* 行内展开 (UI 3.0): 一次只开一行; 换一行时 Key 重新打码 */
  const [expandedId, setExpandedIdRaw] = useState<string | null>(null);
  const [revealKey, setRevealKey] = useState(false);
  const setExpandedId = (id: string | null) => { setExpandedIdRaw(id); setRevealKey(false); };
  /* 默认看「全部」：避免一进来就藏起异常服务商，也避免隐藏/测失败时整行突然消失 */
  const [filterPick, setFilter] = useState<'all' | 'ok' | 'healthy' | 'alert' | 'idle' | null>(null);
  const [defaultProviderId, setDefaultProviderId] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    void (window as any).neox?.getDefaultProvider?.().then((d: { id?: string } | null) => {
      if (alive) setDefaultProviderId(d?.id ?? null);
    }).catch(() => {});
    return () => { alive = false; };
  }, [providers]);
  const byokPrefsTick = useByokPickerPrefsVersion();

  /* 模型信息卡「编辑服务商」带来的意图: 列表加载好、找到这家就直接进编辑页 */
  const [editIntent, setEditIntent] = useState<string | null>(() => takeProviderEditIntent());
  useEffect(() => {
    const onEdit = (e: Event) => {
      const id = (e as CustomEvent<{ id?: string }>).detail?.id;
      takeProviderEditIntent(); /* 已挂着的页由事件接住, 钥匙一并清掉 */
      if (id) setEditIntent(id);
    };
    window.addEventListener(PROVIDER_EDIT_EVENT, onEdit);
    return () => window.removeEventListener(PROVIDER_EDIT_EVENT, onEdit);
  }, []);
  useEffect(() => {
    if (!editIntent) return;
    const p = (providers as any[]).find((x) => x.id === editIntent);
    if (!p) return;
    setEditIntent(null);
    openEditModal(p);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editIntent, providers]);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const exitSelecting = () => { setSelecting(false); setSelected(new Set()); };
  const toggleSelected = (id: string) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  useEffect(() => {
    if (!selecting) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        exitSelecting();
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [selecting]);
  /* 删掉之后列表里没了的 id 不能还算"已选" */
  useEffect(() => {
    if (selected.size === 0) return;
    const alive = new Set((providers as any[]).map((p) => p.id));
    if ([...selected].some((id) => !alive.has(id))) {
      setSelected(new Set([...selected].filter((id) => alive.has(id))));
    }
  }, [providers]);

  /* 状态弹窗 — 点卡片状态徽章展开最近探测结果 (成功/失败都显示) */
  const [errorDetailId, setErrorDetailId] = useState<string | null>(null);
  /** 诊断弹窗里用户指定的探测模型; 打开弹窗时按 provider 默认模型初始化 */
  const [probeModelById, setProbeModelById] = useState<Record<string, string>>({});

  /* 卡片 ⋯ 菜单 — 一次只开一个 */
  const [menuOpenId, setMenuOpenId] = useState<string | null>(null);
  const [menuPos, setMenuPos] = useState<{ top: number; left: number } | null>(null);
  const menuAnchorRef = useRef<HTMLDivElement | null>(null);
  const menuPortalRef = useRef<HTMLDivElement | null>(null);
  const healthPrefsVersion = useProviderHealthPrefsVersion();

  const closeMenu = () => {
    setMenuOpenId(null);
    setMenuPos(null);
  };
  useEffect(() => {
    if (!menuOpenId) return;
    const onDocPointerDown = (e: PointerEvent) => {
      const anchor = menuAnchorRef.current;
      const menu = menuPortalRef.current;
      const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
      const target = e.target as Node;
      const inAnchor = !!anchor && (anchor.contains(target) || path.includes(anchor));
      const inMenu = !!menu && (menu.contains(target) || path.includes(menu));
      if (!inAnchor && !inMenu) closeMenu();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      /* 捕获阶段截断: 这一下 Esc 只关菜单, 绝不冒泡把设置页一起关掉 */
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        closeMenu();
      }
    };
    document.addEventListener('pointerdown', onDocPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onDocPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [menuOpenId]);
  useEffect(() => {
    if (!menuOpenId) return;
    window.addEventListener('resize', closeMenu);
    window.addEventListener('scroll', closeMenu, true);
    return () => {
      window.removeEventListener('resize', closeMenu);
      window.removeEventListener('scroll', closeMenu, true);
    };
  }, [menuOpenId]);

  /* 状态弹窗 Esc 关闭 */
  useEffect(() => {
    if (!errorDetailId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        setErrorDetailId(null);
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [errorDetailId]);

  /* BYOK 列表只列用户自己加的第三方服务商 — Neox Cloud 是订阅网关 (OAuth 登录访问, 非 API+key),
   * 它只是内部路由用的 provider 框架, 绝不能出现在 BYOK 管理页 (更不该被当 BYOK 健康检测)。 */
  const byokProviders = useMemo(
    () => (providers as any[]).filter(p => p.id !== NEOX_CLOUD_PROVIDER_ID),
    [providers],
  );

  /* 统计 */
  const stats = useMemo(() => {
    let healthy = 0, warned = 0, error = 0;
    for (const p of byokProviders) {
      if (isProviderHealthCheckSkipped(p.id)) continue;
      const h: AnyHealth | undefined = healthMap[p.id];
      /* 没测过 (healthMap 里没有记录) 不算「可用」—— 否则标题写「1 个可用」, 列表里却是「未检测」 */
      if (!h) continue;
      const k = resolveHealthKind(h.current);
      /* 慢 = 可用, 计进「健康可用」而不是「异常告警」 */
      if (isUsableKind(k)) healthy++;
      else if (k === 'warn') warned++;
      else if (k === 'err')  error++;
    }
    return { total: byokProviders.length, healthy, alert: warned + error };
  }, [byokProviders, healthMap, healthPrefsVersion]);

  /* 渐进分批挂载服务商行: 35+ 家 BYOK 服务商时首帧只渲前 16 条（铺满可视区），
   * 滚动到底部哨兵按批补渲，将切入「API 服务商」的 50ms 长任务压进 60fps 单帧内 */
  const PROVIDER_PAGE_SIZE = 16;
  const deferredQuery = useDeferredValue(query);
  const [visibleProviderCount, setVisibleProviderCount] = useState(PROVIDER_PAGE_SIZE);
  const providerSentinelRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    setVisibleProviderCount(PROVIDER_PAGE_SIZE);
  }, [query, filterPick]);
  useEffect(() => {
    const el = providerSentinelRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisibleProviderCount((n) => n + PROVIDER_PAGE_SIZE);
        }
      },
      { rootMargin: '240px 0px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [visibleProviderCount, byokProviders.length, query, filterPick]);

  /* 编辑/添加 mode — 向导内自带 OAuth / API Key 二分入口 */
  if (showAddForm || editingProvider) {
    return <ProviderEditForm />;
  }

  const kindOf = (p: any): StatusKind => resolveHealthKind(healthMap[p.id]?.current, { skipped: isProviderHealthCheckSkipped(p.id) });
  void byokPrefsTick;
  const isAvailable = (p: any): boolean => {
    const k = kindOf(p);
    return isByokPinned(p.id) && k !== 'warn' && k !== 'err';
  };
  const availableCount = byokProviders.filter(isAvailable).length;
  const q = deferredQuery.trim().toLowerCase();
  const filter = filterPick ?? 'all';
  const visible = byokProviders.filter((p: any) => {
    const k = kindOf(p);
    if (filter === 'ok' && !isAvailable(p)) return false;
    if (filter === 'healthy' && !isUsableKind(k)) return false;
    if (filter === 'alert' && !(k === 'warn' || k === 'err')) return false;
    if (filter === 'idle' && k !== 'idle') return false;
    if (!q) return true;
    return String(p.name ?? '').toLowerCase().includes(q)
      || String(p.baseUrl ?? '').toLowerCase().includes(q)
      || (p.models ?? []).some((m: any) => String(m?.name ?? '').toLowerCase().includes(q));
  });
  /* 未搜索时把当前默认服务商置顶，避免在几十个服务商里被埋在中间找不到 */
  const orderedVisible = (() => {
    if (q || !defaultProviderId) return visible;
    const idx = visible.findIndex((p: any) => p.id === defaultProviderId);
    if (idx <= 0) return visible;
    return [visible[idx], ...visible.slice(0, idx), ...visible.slice(idx + 1)];
  })();
  const hasMoreProviders = orderedVisible.length > visibleProviderCount;
  const renderedProviders = hasMoreProviders ? orderedVisible.slice(0, visibleProviderCount) : orderedVisible;
  const idleCount = byokProviders.filter((p: any) => kindOf(p) === 'idle').length;

  return (
    <div className="settings-content apiv2">
      {/* UI 3.0 稿 (set-prov3): 页头 = 陶土图标 + 标题 + 一句概况, 右边只有「添加服务商」和「⋯」;
        *   自动测速 / 检测频率 / 多选 / 用量与余额收进「⋯」, 不占版面。 */}
      <header className="pv-head">
        <PageTitle
          title={text('API 服务商', 'API Providers')}
          subtitle={byokProviders.length > 0
            /* 12-12: 没测过的不算可用, 刚配好的一个就写成「1 个，0 个可用」, 像是坏了 —— 只报总数, 有连不上的才说 */
            ? text(
              `用你自己的 Key 接模型 · ${stats.total} 个${stats.alert > 0 ? `，${stats.alert} 个连不上` : ''}`,
              `Bring your own keys · ${stats.total} provider${stats.total === 1 ? '' : 's'}${stats.alert > 0 ? `, ${stats.alert} failing` : ''}`,
            )
            : text('不加也能用 Mevrel 网关；加了优先走你的额度', 'Mevrel gateway works without one; with one, your quota is used first')}
        />
        <div className="pv-head__actions">
          {/* 12-11: 右上三颗按钮原来三种样式 (灰底 chip / 白药丸 / 透明圆) —— 统一成同一套 nx-btn, 同高同圆角:
            * 选择 = ghost, 添加 = primary, ⋯ = ghost 方钮 */}
          {selecting ? (
            <>
              <button
                type="button"
                className="apb apb--plain"
                onClick={() => setSelected(selected.size === byokProviders.length ? new Set() : new Set(byokProviders.map((p: any) => p.id)))}
              >
                {selected.size === byokProviders.length ? text('取消全选', 'Select none') : text('全选', 'Select all')}
              </button>
              <button type="button" className="apb apb--primary" onClick={exitSelecting}>{text('完成', 'Done')}</button>
            </>
          ) : (
          <>
          {byokProviders.length > 1 && (
            <button type="button" className="apb apb--plain" onClick={() => { setExpandedId(null); setSelecting(true); }}>{text('选择', 'Select')}</button>
          )}
          <button type="button" className="apb apb--primary" onClick={() => { resetForm(); setShowAddForm(true); }}>
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M12 5v14M5 12h14"/></svg>
            {text('添加', 'Add')}
          </button>
          {/* 「⋯」复用原检测频率弹层的开关 / 外点关闭 (SettingsPage 里的 healthPopoverRef) */}
          <div className="pv-head__more" ref={healthPopoverRef}>
            <button
              type="button"
              className="apb apb--plain apb--icon"
              onClick={() => setShowHealthIntervalPopover((v: boolean) => !v)}
              aria-label={text('更多', 'More')}
              aria-haspopup="menu"
              aria-expanded={showHealthIntervalPopover}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
                <circle cx="6" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="18" cy="12" r="1.6"/>
              </svg>
            </button>
            {/* 12-11: 五行灰字频率 + 描边玻璃 → 实底菜单 (读全局 --nx-menu-*), 14px 正文, 频率收成一条分段 */}
            {showHealthIntervalPopover && (
              <div className="pv-menu pv-head__menu" role="menu">
                {/* 这是个开关, 不是"点我测一次"的动作 —— 文案说状态 (老文案「手动测速」被读成动作按钮) */}
                <button type="button" role="menuitemcheckbox" aria-checked={autoHealthCheckEnabled}
                  className="pv-menu__item" onClick={handleAutoHealthCheckToggle}>
                  <span>{text('自动测速', 'Auto health checks')}</span>
                  <span className={`apf-switch${autoHealthCheckEnabled ? ' is-on' : ''}`} aria-hidden />
                </button>
                {/* 自动测速关着时频率不生效 —— 灰掉, 别向用户承诺没发生的事 */}
                <div className={`pv-menu__seg${autoHealthCheckEnabled ? '' : ' is-disabled'}`} role="radiogroup" aria-label={text('检测频率', 'Check interval')}>
                  {[5, 10, 30, 60, 180].map((m: number) => (
                    <button
                      key={m}
                      type="button"
                      role="menuitemradio"
                      aria-checked={healthCheckIntervalMinutes === m}
                      title={formatHealthIntervalLabel(m)}
                      className={`pv-menu__seg-opt${healthCheckIntervalMinutes === m ? ' is-on' : ''}`}
                      onClick={() => handleHealthIntervalChange(m)}
                      disabled={!autoHealthCheckEnabled}
                    >
                      {m < 60 ? text(`${m} 分`, `${m}m`) : text(`${m / 60} 时`, `${m / 60}h`)}
                    </button>
                  ))}
                </div>
                <div className="pv-menu__sep" />
                <button type="button" role="menuitem" className="pv-menu__item" onClick={() => {
                  setShowHealthIntervalPopover(false);
                  for (const p of byokProviders) if (!isProviderHealthCheckSkipped(p.id)) void checkProviderHealth(p);
                }}>
                  {text('全部检测一次', 'Check all now')}
                </button>
                <button type="button" role="menuitem" className="pv-menu__item"
                  onClick={() => { setShowHealthIntervalPopover(false); ctx.setUsageSource?.('local'); ctx.setActiveTab?.('usage'); }}>
                  <span>{text('用量与余额', 'Usage & balances')}</span>
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m9 6 6 6-6 6" /></svg>
                </button>
              </div>
            )}
          </div>
          </>
          )}
        </div>
      </header>


      {byokProviders.length > 3 && (
        <div className="pv-toolbar">
          <Segmented
            value={filter}
            onChange={(v) => React.startTransition(() => setFilter(v as typeof filter))}
            options={[
              { value: 'all', label: text(`全部 ${stats.total}`, `All ${stats.total}`) },
              { value: 'ok', label: text(`菜单显示 ${availableCount}`, `In picker ${availableCount}`) },
              ...(stats.healthy > 0 ? [{ value: 'healthy', label: text(`正常 ${stats.healthy}`, `Healthy ${stats.healthy}`) }] : []),
              { value: 'alert', label: text(`异常 ${stats.alert}`, `Failing ${stats.alert}`) },
              { value: 'idle', label: text(`未检测 ${idleCount}`, `Unchecked ${idleCount}`) },
            ]}
          />
          <div className="skills-toolbar__search pv-toolbar__search">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
            <input className="nx-bare-input" value={query} onChange={(e) => setQuery(e.target.value)}
              placeholder={text('搜名字、地址或模型', 'Search name, URL or model')} aria-label={text('搜索服务商', 'Search providers')} />
            {query && (
              <button
                type="button"
                className="pv-toolbar__clear"
                onClick={() => setQuery('')}
                aria-label={text('清空搜索', 'Clear search')}
                title={text('清空搜索', 'Clear search')}
              >×</button>
            )}
          </div>
        </div>
      )}

      {/* ---------- 卡片列表 ---------- */}
      {loading ? (
        <div className="apiv2__empty neox-text-shimmer">{text('加载中…', 'Loading...')}</div>
      ) : byokProviders.length === 0 ? (
        <div className="apiv2__empty">
          <img className="nx-illus" src={NeoxIllus.routing} alt="" aria-hidden draggable={false} />
          <h3>{text('还没有自定义服务商', 'No custom providers yet')}</h3>
          <p>{text('接入你自己的 API Key,该服务商会优先用你的额度;不加也能正常用 Mevrel 网关。', 'Connect your own API key to use your quota first. Without one, Mevrel gateway still works.')}</p>
          <button
            type="button"
            className="apb apb--primary apb--lg"
            onClick={() => { resetForm(); setShowAddForm(true); }}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M12 5v14M5 12h14"/></svg>
            <span>{text('添加服务商', 'Add Provider')}</span>
          </button>
        </div>
      ) : visible.length === 0 ? (
        <div className="pv-none">
          <span>{text('没有符合条件的服务商', 'No providers match')}</span>
          {(query || filter !== 'all') && (
            <button type="button" className="ppg-link" style={{ marginLeft: 10 }} onClick={() => { setQuery(''); setFilter('all'); }}>
              {text('显示全部', 'Show all')}
            </button>
          )}
        </div>
      ) : (
        <section className={`pv-list${selecting ? ' is-selecting' : ''}`}>
          {renderedProviders.map((provider: any) => {
            const health: AnyHealth = healthMap[provider.id] || { history: [] };
            const healthCheckSkipped = isProviderHealthCheckSkipped(provider.id);
            const kind = resolveHealthKind(health.current, { skipped: healthCheckSkipped });
            const availability = healthCheckSkipped ? null : computeAvailability(health.history || []);
            /* 状态列文字: 健康写延迟, 较慢写延迟 + 较慢, 出错写一句原因, 没测写未检测 */
            const latestRec = (health.history || [])[(health.history || []).length - 1];
            const errShort = latestRec?.httpStatus === 401 || latestRec?.httpStatus === 403
              ? text('Key 无效', 'Bad key')
              : statusLabel(health.current, zh);
            /* 12-03: 不出「8688 ms」这种程序员单位 —— 按秒、一位小数 */
            const secs = typeof health.latency === 'number' ? `${(health.latency / 1000).toFixed(1)} ${zh ? '秒' : 's'}` : '—';
            const statusText = healthCheckSkipped ? text('不测速', 'Skipped')
              : isTestingRow(health) ? text('检测中', 'Testing')
              : kind === 'ok' ? `${secs}${availability != null && availability < 100 ? ` · ${availability}%` : ''}`
              : kind === 'slow' ? text(`${secs} · 较慢`, `${secs} · slow`)
              : kind === 'err' ? errShort
              : statusLabel(health.current, zh);
            const lastError = kind === 'err' && latestRec
              ? [latestRec.httpStatus, httpStatusHint(latestRec.httpStatus, zh) || latestRec.error].filter(Boolean).join(' · ')
              : '';
            const isOpen = expandedId === provider.id;
            const brand = providerRowBrand(provider);
            const isMenuOpen = menuOpenId === provider.id;
            const isTesting = !healthCheckSkipped && health.current === 'testing';

            return (
              <React.Fragment key={provider.id}>
              <article
                className={`pv-row pv-row--${kind}${isTesting ? ' is-testing' : ''}${healthCheckSkipped ? ' is-health-skipped' : ''}${isOpen ? ' is-open' : ''}${selecting && selected.has(provider.id) ? ' is-selected' : ''}`}
              >
                <div
                  className="pv-row__line"
                  role="button"
                  tabIndex={0}
                  aria-expanded={selecting ? undefined : isOpen}
                  onClick={() => (selecting ? toggleSelected(provider.id) : setExpandedId(isOpen ? null : provider.id))}
                  /* 12-12: 删一个服务商原来只能先展开再点 ⋯, 或者进多选 —— 右键行直接出同一份菜单 */
                  onContextMenu={(e) => {
                    if (selecting) return;
                    e.preventDefault();
                    setMenuPos({
                      top: Math.max(8, Math.min(e.clientY, window.innerHeight - 260)),
                      left: Math.max(8, Math.min(e.clientX, window.innerWidth - 216)),
                    });
                    setMenuOpenId(provider.id);
                  }}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (selecting) toggleSelected(provider.id); else setExpandedId(isOpen ? null : provider.id); } }}
                >
                  {/* 仅在进入「选择」模式时展示勾选列；平时保留稳定的品牌图标，避免悬停时图标消失变成空框造成困惑和误触 */}
                  {selecting && (
                    <span
                      className="apiv2__card-check pv-row__check"
                      role="checkbox"
                      aria-checked={selected.has(provider.id)}
                      aria-label={text('选择', 'Select')}
                    >
                      {selected.has(provider.id) && (
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="m5 12 5 5L20 7" /></svg>
                      )}
                    </span>
                  )}
                  <span className={`pv-row__icon apiv2__card-icon--${brand}`} aria-hidden>
                    {brand === 'generic' ? (
                      <GenericApiIcon />
                    ) : (
                      <ProviderBrandIcon brand={brand} size={22} />
                    )}
                  </span>
                  <span className="pv-row__main">
                    <span className="pv-row__name">
                      <span className="pv-name" title={provider.name}>{provider.name}</span>
                      {defaultProviderId === provider.id && (
                        <span className="pv-default-tag">{text('默认', 'Default')}</span>
                      )}
                      <ProviderPinTag providerId={provider.id} zh={zh} />
                    </span>
                    <span className="pv-row__sub">
                      {protocolName(provider.protocol)} · {provider.models.length} {zh ? '个模型' : `model${provider.models.length === 1 ? '' : 's'}`}
                      {provider.baseUrl ? <> · <span className="pv-row__host">{hostOf(provider.baseUrl)}</span></> : null}
                    </span>
                  </span>
                  {/* 状态: 小字形 + 文字, 不用色块签; 点它看探测诊断 */}
                  <button
                    type="button"
                    className={`pv-row__status is-${isTesting ? 'testing' : kind}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (isTesting) return;
                      const models = (provider.models || []).map((m: any) => m?.name).filter(Boolean) as string[];
                      const preferred = models.find((n) => !/image|dall-?e|imagen|gpt-image|imagine|flux|sdxl/i.test(n))
                        || provider.defaultModel
                        || provider.lastSelectedModel
                        || models[0]
                        || '';
                      setProbeModelById((prev) => ({ ...prev, [provider.id]: prev[provider.id] || preferred }));
                      setErrorDetailId(provider.id);
                    }}
                    title={text('查看探测诊断', 'View probe diagnostics')}
                  >
                    <StatusGlyph kind={isTesting ? 'testing' : kind} />
                    <span>{statusText}</span>
                  </button>
                  {!selecting && (
                    <svg className="pv-row__chev" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                      <path d={isOpen ? 'm6 9 6 6 6-6' : 'm9 6 6 6-6 6'} />
                    </svg>
                  )}
                </div>

                {isOpen && !selecting && (
                  <div className="pv-row__panel">
                    <div className="pv-row__fields">
                      <InlineField
                        label="API Key"
                        secret
                        zh={zh}
                        value={provider.apiKey || ''}
                        display={revealKey ? (provider.apiKey || '—') : maskKey(provider.apiKey)}
                        reveal={revealKey}
                        onReveal={provider.apiKey ? () => setRevealKey((v) => !v) : undefined}
                        onDelegate={(provider.channels?.length ?? 0) > 1 ? () => openEditModal(provider) : undefined}
                        onSave={async (next) => {
                          await saveProviderField(provider.id, { apiKey: next });
                          if (healthCheckSkipped) setProviderHealthCheckSkipped(provider.id, false);
                          void checkProviderHealth({ ...provider, apiKey: next });
                        }}
                      />
                      <InlineField
                        label={text('接口地址', 'Base URL')}
                        zh={zh}
                        allowClear
                        value={provider.baseUrl || ''}
                        display={provider.baseUrl || text('默认地址', 'Default')}
                        onDelegate={(provider.channels?.length ?? 0) > 1 ? () => openEditModal(provider) : undefined}
                        onSave={async (next) => {
                          const g = next ? detectEndpoint(next) : undefined;
                          const normalizedUrl = g?.baseUrl ?? next;
                          await saveProviderField(provider.id, { baseUrl: normalizedUrl });
                          if (healthCheckSkipped) setProviderHealthCheckSkipped(provider.id, false);
                          void checkProviderHealth({ ...provider, baseUrl: normalizedUrl });
                        }}
                      />
                    </div>
                    <div className="pv-row__foot">
                      {/* 模型只写名字, 不套等宽字边框签 */}
                      <span className="pv-row__models" title={provider.models.map((m: any) => m.name).join('\n')}>
                        {provider.models.slice(0, 3).map((m: any) => m.name).join(' · ')}
                        {provider.models.length > 3 && <em> +{provider.models.length - 3}</em>}
                      </span>
                      <div className="pv-row__acts">
                        {isTesting ? (
                          <button type="button" className="apb" onClick={() => cancelHealthCheck(provider.id)}>{text('停止检测', 'Stop')}</button>
                        ) : (
                          <button type="button" className="apb" onClick={() => {
                            if (healthCheckSkipped) setProviderHealthCheckSkipped(provider.id, false);
                            void checkProviderHealth(provider);
                          }}>{text('测试连接', 'Test')}</button>
                        )}
                        <button type="button" className="apb apb--plain" onClick={() => openEditModal(provider)}>{text('编辑', 'Edit')}</button>
                        <div className="pv-row__menu" ref={isMenuOpen ? menuAnchorRef : undefined}>
                          <button
                            type="button"
                            className="apb apb--plain apb--icon"
                            onClick={(e) => {
                              if (isMenuOpen) { closeMenu(); return; }
                              const rect = e.currentTarget.getBoundingClientRect();
                              const menuW = 204;
                              const menuH = 232;
                              const top = rect.bottom + 6 + menuH > window.innerHeight
                                ? Math.max(8, rect.top - menuH - 6)
                                : rect.bottom + 6;
                              setMenuPos({
                                top,
                                left: Math.max(8, Math.min(rect.right - menuW, window.innerWidth - menuW - 12)),
                              });
                              setMenuOpenId(provider.id);
                            }}
                            aria-label={text('更多', 'More')}
                            aria-haspopup="menu"
                            aria-expanded={isMenuOpen}
                          >
                            <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden><circle cx="6" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="18" cy="12" r="1.6"/></svg>
                          </button>
                        </div>
                      </div>
                    </div>
                    {lastError && <div className="pv-row__err">{text('上次检测：', 'Last check: ')}{lastError}</div>}
                  </div>
                )}
              </article>
              {isMenuOpen && menuPos && createPortal(
                <div
                  ref={menuPortalRef}
                  className="pv-menu is-portaled"
                  style={{ top: menuPos.top, left: menuPos.left }}
                  role="menu"
                  onClick={(e) => e.stopPropagation()}
                >
                  {healthCheckSkipped ? (
                    <button
                      type="button"
                      role="menuitem"
                      className="pv-menu__item"
                      onClick={(e) => {
                        e.stopPropagation();
                        setProviderHealthCheckSkipped(provider.id, false);
                        closeMenu();
                      }}
                    >
                      {text('恢复测速', 'Resume checks')}
                    </button>
                  ) : isTesting ? (
                    <button type="button" role="menuitem" className="pv-menu__item"
                            onClick={(e) => { e.stopPropagation(); cancelHealthCheck(provider.id); closeMenu(); }}>
                      {text('停止检测', 'Stop check')}
                    </button>
                  ) : (
                    <button type="button" role="menuitem" className="pv-menu__item"
                            onClick={(e) => { e.stopPropagation(); checkProviderHealth(provider); closeMenu(); }}>
                      {text('立即测速', 'Check now')}
                    </button>
                  )}
                  {!healthCheckSkipped && (
                    <button
                      type="button"
                      role="menuitem"
                      className="pv-menu__item"
                      onClick={(e) => {
                        e.stopPropagation();
                        if (isTesting) cancelHealthCheck(provider.id);
                        setProviderHealthCheckSkipped(provider.id, true);
                        closeMenu();
                      }}
                    >
                      {text('不用测速', 'Skip checks')}
                    </button>
                  )}
                  {defaultProviderId !== provider.id && (
                    <button type="button" role="menuitem" className="pv-menu__item"
                            onClick={(ev) => { ev.stopPropagation(); setDefaultProviderId(provider.id); handleSetDefault(provider.id, ev); closeMenu(); }}>
                      {text('设为默认', 'Set as default')}
                    </button>
                  )}
                  <button
                    type="button"
                    role="menuitem"
                    className="pv-menu__item"
                    onClick={(ev) => {
                      ev.stopPropagation();
                      setByokPinned(provider.id, !isByokPinned(provider.id));
                      closeMenu();
                    }}
                  >
                    {isByokPinned(provider.id) ? text('从模型选择器隐藏', 'Hide from model picker') : text('显示到模型选择器', 'Show in model picker')}
                  </button>
                  <div className="pv-menu__sep" />
                  <button type="button" role="menuitem" className="pv-menu__item is-danger"
                          onClick={(ev) => { ev.stopPropagation(); handleDeleteProvider(provider.id, ev); closeMenu(); }}>
                    {text('删除', 'Delete')}
                  </button>
                </div>,
                document.body,
              )}
              </React.Fragment>
            );
          })}
          {hasMoreProviders && <div ref={providerSentinelRef} style={{ height: 1 }} aria-hidden="true" />}
        </section>
      )}

      {selecting && (() => {
        const ids = [...selected];
        const none = ids.length === 0;
        const bulkBtn = (label: string, onClick: () => void, extra?: string) => (
          <button type="button" className={`apiv2-bulk__btn${extra ? ` ${extra}` : ''}`} disabled={none} onClick={onClick}>{label}</button>
        );
        return (
          <div className="apiv2-bulk" role="toolbar" aria-label={text('批量操作', 'Bulk actions')}>
            <span className="apiv2-bulk__count">
              {none ? text('点行选择', 'Click rows to select') : text(`已选 ${ids.length} 个`, `${ids.length} selected`)}
            </span>
            {bulkBtn(text('显示到菜单', 'Show in menu'), () => ids.forEach((id) => setByokPinned(id, true)))}
            {bulkBtn(text('从菜单隐藏', 'Hide from menu'), () => ids.forEach((id) => setByokPinned(id, false)))}
            <span className="apiv2-bulk__sep" aria-hidden />
            {bulkBtn(text('立即测速', 'Check now'), () => {
              for (const id of ids) {
                const p = byokProviders.find((x: any) => x.id === id);
                if (!p) continue;
                if (isProviderHealthCheckSkipped(id)) setProviderHealthCheckSkipped(id, false);
                void checkProviderHealth(p);
              }
            })}
            {bulkBtn(text('不再测速', 'Skip checks'), () => ids.forEach((id) => {
              if (healthMap[id]?.current === 'testing') cancelHealthCheck(id);
              setProviderHealthCheckSkipped(id, true);
            }))}
            <span className="apiv2-bulk__sep" aria-hidden />
            {bulkBtn(text('删除', 'Delete'), () => {
              void (async () => {
                if (await handleDeleteProviders(ids)) setSelected(new Set());
              })();
            }, 'is-danger')}
          </div>
        );
      })()}

      {errorDetailId && (() => {
        const p = byokProviders.find((x: any) => x.id === errorDetailId);
        const h: AnyHealth | undefined = healthMap[errorDetailId];
        if (!p) return null;
        const isTestingNow = h?.current === 'testing';
        const recent = [...(h?.history || [])].slice(-10).reverse();
        const latest = recent[0];
        const modelOptions = ((p.models || []).map((m: any) => m?.name).filter(Boolean) as string[]);
        const selectedModel = probeModelById[p.id]
          || latest?.model
          || p.defaultModel
          || p.lastSelectedModel
          || modelOptions[0]
          || '';
        const latestHint = httpStatusHint(latest?.httpStatus, zh);
        const currentKind = statusKindOf(h?.current);
        const latestKind = latest ? statusKindOf(latest.status) : currentKind;
        const cachedLatency = typeof h?.latency === 'number' && h.latency > 0
          ? `${(h.latency / 1000).toFixed(1)} ${zh ? '秒' : 's'}`
          : null;
        const latestHeadline = latest
          ? (latestKind === 'ok'
              ? text(`连通正常 · ${(latest.latency / 1000).toFixed(1)} 秒`, `Healthy · ${(latest.latency / 1000).toFixed(1)}s`)
              : latestKind === 'slow'
                ? text(`连通正常 · 偏慢 ${(latest.latency / 1000).toFixed(1)} 秒`, `Healthy but slow · ${(latest.latency / 1000).toFixed(1)}s`)
                : (latestHint || statusLabel(latest.status, zh)))
          : (currentKind !== 'idle'
              ? (currentKind === 'ok'
                  ? text(`上次状态：连通正常${cachedLatency ? ` · ${cachedLatency}` : ''}`, `Last status: Healthy${cachedLatency ? ` · ${cachedLatency}` : ''}`)
                  : currentKind === 'slow'
                    ? text(`上次状态：偏慢${cachedLatency ? ` · ${cachedLatency}` : ''}`, `Last status: Slow${cachedLatency ? ` · ${cachedLatency}` : ''}`)
                    : text(`上次状态：连接异常${cachedLatency ? ` · ${cachedLatency}` : ''}`, `Last status: Error${cachedLatency ? ` · ${cachedLatency}` : ''}`))
              : null);
        const latestDetail = latest?.error
          || (latest && latestKind === 'ok'
                ? text('探测成功，服务商可正常响应。', 'Probe succeeded — provider responded normally.')
                : latest && latest.status === 'poor' && !latest.error
                  ? text('连接正常但响应偏慢。', 'Reachable but slow.')
                  : !latest && currentKind !== 'idle'
                    ? text('历史明细已过期，点击下方「重新测速」获取最新诊断详情。', 'Detailed logs expired — click Re-check below for fresh diagnostics.')
                    : null);
        const hasStatus = Boolean(latest || currentKind !== 'idle');

        return createPortal(
          <div className="apiv2-errm__overlay" onClick={() => setErrorDetailId(null)}>
            <div className="apiv2-errm" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
              <header className="apiv2-errm__head">
                <div className="apiv2-errm__title">
                  <span className={`apiv2__pill-dot apiv2-errm__dot--${currentKind}`} />
                  <div>
                    <h3>{p.name}</h3>
                    <p>{text('最近探测诊断', 'Recent probe diagnostics')}</p>
                  </div>
                </div>
                <button type="button" className="apiv2-errm__close" onClick={() => setErrorDetailId(null)} aria-label={text('关闭', 'Close')}>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
                    <path d="M6 6l12 12M18 6L6 18" />
                  </svg>
                </button>
              </header>

              <div className="apiv2-errm__model">
                <label htmlFor={`probe-model-${p.id}`}>{text('测试模型', 'Probe model')}</label>
                {modelOptions.length > 0 ? (
                  <CustomSelect
                    id={`probe-model-${p.id}`}
                    className="apiv2-errm__model-select"
                    value={selectedModel}
                    disabled={isTestingNow}
                    options={modelOptions.map((name) => ({ value: name, label: name }))}
                    onChange={(next) => setProbeModelById((prev) => ({ ...prev, [p.id]: next }))}
                  />
                ) : (
                  <input
                    id={`probe-model-${p.id}`}
                    type="text"
                    value={selectedModel}
                    disabled={isTestingNow}
                    placeholder={text('输入模型 ID', 'Model id')}
                    onChange={(e) => setProbeModelById((prev) => ({ ...prev, [p.id]: e.target.value }))}
                  />
                )}
              </div>

              {isTestingNow ? (
                <div className="apiv2-errm__empty apiv2-errm__empty--testing neox-text-shimmer">
                  {text(`正在用 ${selectedModel || '…'} 探测…`, `Probing with ${selectedModel || '…'}…`)}
                </div>
              ) : hasStatus ? (
                <div className={`apiv2-errm__summary apiv2-errm__summary--${latestKind}`}>
                  {latestHeadline && <div className="apiv2-errm__diag">{latestHeadline}</div>}
                  {latestDetail && <div className="apiv2-errm__raw">{latestDetail}</div>}
                  {latest?.model && (
                    <div className="apiv2-errm__meta">{text('模型', 'Model')}: {latest.model}</div>
                  )}
                  <div className="apiv2-errm__endpoint" title={p.baseUrl || ''}>{p.baseUrl || '—'}</div>
                  {latest && <div className="apiv2-errm__meta">{fmtTime(latest.timestamp, zh)}</div>}
                </div>
              ) : (
                <div className="apiv2-errm__empty">
                  {text('还没有探测记录。选好模型后点「开始测速」。', 'No probe records yet. Pick a model and hit Start check.')}
                </div>
              )}

              {recent.length > 1 && (
                <div className="apiv2-errm__list">
                  <div className="apiv2-errm__list-label">{text('历史记录', 'History')}</div>
                  {recent.slice(1).map((r, i) => (
                    <div key={r.timestamp + '-' + i} className="apiv2-errm__row">
                      <span className={`apiv2-errm__row-badge apiv2-errm__row-badge--${statusKindOf(r.status)}`}>
                        {r.httpStatus ? r.httpStatus : statusLabel(r.status, zh)}
                      </span>
                      <span className="apiv2-errm__row-msg" title={r.error || r.model || ''}>
                        {r.error
                          || httpStatusHint(r.httpStatus, zh)
                          || (r.model ? `${statusLabel(r.status, zh)} · ${r.model}` : statusLabel(r.status, zh))}
                      </span>
                      <span className="apiv2-errm__row-time">{fmtTime(r.timestamp, zh)}</span>
                    </div>
                  ))}
                </div>
              )}

              <footer className="apiv2-errm__foot">
                <button type="button" className="apb apb--lg" onClick={() => { openEditModal(p); setErrorDetailId(null); }}>
                  {text('去编辑配置', 'Edit config')}
                </button>
                <button
                  type="button"
                  className="apb apb--primary apb--lg"
                  disabled={isTestingNow || !selectedModel}
                  onClick={() => {
                    void checkProviderHealth(p, { model: selectedModel });
                  }}
                >
                  {isTestingNow
                    ? text('探测中…', 'Probing…')
                    : (hasStatus ? text('重新测速', 'Re-check') : text('开始测速', 'Start check'))}
                </button>
              </footer>
            </div>
          </div>,
          document.body,
        );
      })()}

      {/* Mevrel 默认可用模型 catalog 已从 BYOK 页移除 — 跟自带 Key 无关, 属于账户/订阅范畴 */}

    </div>
  );
};

/** 就地改一项 (Key / 地址) —— 失败要让用户看见原因, 并把错误抛回给编辑框显示「没存上」 */
async function saveProviderField(id: string, patch: { apiKey?: string; baseUrl?: string }): Promise<void> {
  try {
    await window.neox.updateProvider(id, patch as any);
  } catch (err) {
    dispatchOpFailedFromError(defaultIsZh() ? '保存服务商' : 'Save provider', err, 'Failed to update provider');
    throw err;
  }
}

/* 展开面板里的就地编辑框 (12-11)。
 *   看: 一个框显示当前值 (Key 打码), 悬停出铅笔。
 *   改: 点框 → 变输入框 (Key 是空框等粘贴, 改打码串没意义; 地址带原值) → 回车 / 移开即存, Esc 放弃。
 *   onDelegate: 这一项不适合就地改 (多协议服务商), 点框直接进完整编辑。 */
const InlineField: React.FC<{
  label: string;
  value: string;
  display: string;
  zh: boolean;
  secret?: boolean;
  allowClear?: boolean;
  reveal?: boolean;
  onReveal?: () => void;
  onDelegate?: () => void;
  onSave: (next: string) => Promise<void>;
}> = ({ label, value, display, zh, secret, allowClear, reveal, onReveal, onDelegate, onSave }) => {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [state, setState] = useState<'idle' | 'saving' | 'saved' | 'copied' | 'error'>('idle');
  const doneRef = useRef(false);
  const text = (cn: string, en: string) => (zh ? cn : en);

  const handleCopy = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!value) return;
    void navigator.clipboard?.writeText?.(value).then(() => {
      setState('copied');
      window.setTimeout(() => setState((s) => (s === 'copied' ? 'idle' : s)), 1500);
    }).catch(() => {});
  };

  const begin = () => {
    if (onDelegate) { onDelegate(); return; }
    doneRef.current = false;
    setDraft(secret ? '' : value);
    setState('idle');
    setEditing(true);
  };
  const commit = async () => {
    if (doneRef.current) return;
    doneRef.current = true;
    const next = draft.trim();
    setEditing(false);
    if ((!next && !allowClear) || next === value) return;
    setState('saving');
    try {
      await onSave(next);
      setState('saved');
      window.setTimeout(() => setState((s) => (s === 'saved' ? 'idle' : s)), 1600);
    } catch {
      setState('error');
    }
  };
  const cancel = () => { doneRef.current = true; setEditing(false); };

  return (
    <div className="pv-field">
      <span className="pv-field__label">
        {label}
        {state === 'saving' && <em>{text('保存中…', 'Saving…')}</em>}
        {state === 'saved' && <em className="is-ok">{text('已保存', 'Saved')}</em>}
        {state === 'copied' && <em className="is-ok">{text('已复制', 'Copied')}</em>}
        {state === 'error' && <em className="is-err">{text('没存上', 'Not saved')}</em>}
      </span>
      {editing ? (
        <span className="pv-field__box is-editing">
          <input
            /* 不用 type=password: 设置页全局输入框样式只给 type=text 的 nx-bare-input 让路, password 会再画一圈框; 打码走 CSS */
            className={`pv-field__input nx-bare-input${secret && !reveal ? ' is-masked' : ''}`}
            autoFocus
            value={draft}
            type="text"
            placeholder={secret ? text('粘贴新的 Key', 'Paste a new key') : ''}
            spellCheck={false}
            autoComplete="off"
            onChange={(e) => setDraft(secret ? e.target.value.replace(/\s+/g, '') : e.target.value)}
            onPaste={(e) => {
              if (!secret) return;
              const raw = e.clipboardData.getData('text');
              const cleaned = cleanPastedSecret(raw);
              if (cleaned && cleaned !== raw) { e.preventDefault(); setDraft(cleaned); }
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === 'Enter') { e.preventDefault(); void commit(); }
              if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); e.nativeEvent.stopImmediatePropagation?.(); cancel(); }
            }}
            onBlur={() => { void commit(); }}
          />
          <kbd className="pv-field__hint" aria-hidden>↵</kbd>
        </span>
      ) : (
        <span
          className="pv-field__box is-editable"
          role="button"
          tabIndex={0}
          title={text('点击修改', 'Click to edit')}
          onClick={begin}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); begin(); } }}
        >
          <span className="pv-field__val">{display}</span>
          {value && (
            <button
              type="button"
              className={`pv-field__eye${state === 'copied' ? ' is-copied' : ''}`}
              onClick={handleCopy}
              title={state === 'copied' ? text('已复制', 'Copied') : text('复制', 'Copy')}
              aria-label={state === 'copied' ? text('已复制', 'Copied') : text('复制', 'Copy')}
            >
              {state === 'copied' ? (
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m5 12 5 5L20 7" /></svg>
              ) : (
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden><rect x="9" y="9" width="13" height="13" rx="2.5" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></svg>
              )}
            </button>
          )}
          {onReveal && (
            <button type="button" className="pv-field__eye" onClick={(e) => { e.stopPropagation(); onReveal(); }}
              title={reveal ? text('隐藏', 'Hide') : text('显示', 'Show')}
              aria-label={reveal ? text('隐藏', 'Hide') : text('显示', 'Show')}>
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" /><circle cx="12" cy="12" r="3" />
                {reveal && <path d="M4 20 20 4" />}
              </svg>
            </button>
          )}
          <svg className="pv-field__pen" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4Z" />
          </svg>
        </span>
      )}
    </div>
  );
};

const ProviderPinTag: React.FC<{ providerId: string; zh: boolean }> = ({ providerId, zh }) => {
  const pinned = useByokPinned(providerId);
  const text = (cn: string, en: string) => (zh ? cn : en);
  if (pinned) return null;
  return (
    <button
      type="button"
      className="apiv2__pin-tag apiv2__pin-tag--toggle"
      onClick={(e) => {
        e.stopPropagation();
        setByokPinned(providerId, true);
      }}
      title={text('点击显示到 BYOK 菜单', 'Click to show in the BYOK menu.')}
    >
      <svg viewBox="0 0 16 16" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M9 2 6 4l-3 1 3 3-1 5 4-3 4 3-1-5 3-3-3-1-3-2Z" />
      </svg>
      <span>{text('已从菜单隐藏', 'Hidden from menu')}</span>
    </button>
  );
};

export default ProvidersTab;
