import React from 'react';
import { createPortal } from 'react-dom';
import { useContextProfile, setContextProfile, requestModeName } from './ContextModeSection';
import { useOutputStyle, outputStyleLabel, fetchStyles, setOutputStyle } from './OutputStyleSection';
import { useApprovalMode, type ApprovalMode } from './approvalModeStore';
import { readSavedConductor, getConductorMenuState, CONDUCTOR_MENU_STATE_EVENT, CONDUCTOR_SET_EVENT, type SavedConductor } from './ConductorChip';
import { useCloudAgentAvailable } from '../shell/editionHooks';
import { isNeoxCloudProviderId } from '../../../shared/neoxCloud';
import { NeoxIllus } from '../../media/illus';
import { kbd } from '../../utils/keymap';
import { useContextSnapshot } from '../../state/contextSnapshot';
import { useNeoxRuntime } from '../../app/NeoxRuntimeContext';
import { autoCompactThresholdFor } from '@mevrel/kernel/core/autoCompactThreshold.js';
import { ProviderBrandIcon, inferProviderBrand } from './ProviderBrandIcon';
import { ContextUsagePanel } from './ContextUsagePanel';
import { DirectorPickerRow } from './DirectorPickerRow';
import { UiSlot } from '../shell/uiSlots';

const Z = 100000;
const MARGIN = 8;
const GAP = 10;
const MIN_W = 252;

export type PlusApprovalOption = { key: ApprovalMode; label: string };

type Opt = {
  id: string;
  label: string;
  hint?: string;
  /** 这一项前面起一个分组小标题 */
  section?: string;
  /** 选项前的小图 (原插画卡片那张, 缩成图标) */
  art?: string;
  /** 或者一个图标 (模型的品牌 logo) */
  icon?: React.ReactNode;
  on?: boolean;
  disabled?: boolean;
  /** 开关行 (MCP): 点了切开关、菜单不收 */
  toggle?: boolean;
  onPick: () => void;
};
type Row = {
  id: string;
  label: string;
  hint?: string;
  icon: React.ReactNode;
  sepBefore?: boolean;
  disabled?: boolean;
  onClick?: () => void;
  /** 有选项: 点了在菜单里换成这一层 */
  opts?: () => { opts: Opt[] | null; foot?: { label: string; onClick: () => void }; empty?: string };
  /** 这一层不是选项列表, 自己画 (上下文用量) */
  custom?: () => React.ReactNode;
};

const fmtTok = (n: number) => (n >= 1_000_000 ? `${Math.round((n / 1_000_000) * 10) / 10}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(Math.round(n)));
const pos = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

const strokeIcon = (d: React.ReactNode) => (
  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>
);
const Check = () => (
  <svg className="nx-pm__check" viewBox="0 0 12 12" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m2.5 6.2 2.3 2.3 4.7-5" /></svg>
);
const Chev = ({ back }: { back?: boolean }) => (
  <svg className="nx-pm__chev" viewBox="0 0 12 12" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d={back ? 'M7.5 2.5 4.5 6l3 3.5' : 'm4.5 2.5 3 3.5-3 3.5'} />
  </svg>
);

type McpRow = { id: string; name?: string; enabled?: boolean; scope?: string; transport?: string };

export const ComposerPlusMenu: React.FC<{
  anchorRef: React.RefObject<HTMLElement | null>;
  isZh: boolean;
  disabled?: boolean;
  attachmentCount: number;
  contextPct?: number | null;
  /** 上下文这一层: 已用 / 窗口大小 (token) */
  contextUsed?: number;
  contextMax?: number;
  hideContext?: boolean;
  hideMcp?: boolean;
  hideApproval?: boolean;
  hideRunDest?: boolean;
  hideVoice?: boolean;
  chatMode: boolean;
  sessionId: string | null;
  selectedProviderId?: string | null;
  approvalOptions: PlusApprovalOption[];
  closing?: boolean;
  /** 一打开就停在某一层 (「指挥中」小标 → conductor) */
  initialLevel?: string | null;
  /** 只开这一层 (标准输入框的上下文签): 返回 / Esc 直接关, 不回一级 —— 一级菜单是简约输入框的 */
  lockLevel?: boolean;
  onClose: () => void;
  onPickFiles: () => void;
  onVoice: () => void;
  onSkills: () => void;
  onContext: () => void;
  onConductor: () => void;
  onChatMode: (chat: boolean) => void;
  /** 选了某个权限档 (「都不问」由父组件先弹双勾确认) */
  onApproval: (mode: ApprovalMode) => void;
}> = (p) => {
  const { isZh } = p;
  const t = (zh: string, en: string) => (isZh ? zh : en);
  const profile = useContextProfile();
  const outputStyle = useOutputStyle();
  const approvalMode = useApprovalMode(p.sessionId);
  const cloudNotOpen = !useCloudAgentAvailable();
  const hideMcp = p.hideMcp || p.chatMode;
  const hideApproval = p.hideApproval || p.chatMode;
  const hideRunDest = p.hideRunDest || p.chatMode;

  const ref = React.useRef<HTMLDivElement>(null);
  const [style, setStyle] = React.useState<React.CSSProperties | null>(null);
  const [place, setPlace] = React.useState<'above' | 'below'>('above');
  /* 当前在哪一层: null = 一级 */
  const [level, setLevel] = React.useState<string | null>(p.initialLevel ?? null);
  React.useEffect(() => { if (p.initialLevel) setLevel(p.initialLevel); }, [p.initialLevel]);

  const [styles, setStyles] = React.useState<Array<{ id: string; name: string; description: string; builtin: boolean }> | null>(null);
  const [mcp, setMcp] = React.useState<{ on: boolean; list: McpRow[] } | null>(null);
  const [cloudActive, setCloudActive] = React.useState(false);
  /* 上下文这一层: 跟原来的上下文弹层同一份数据 (会话快照) + 同一个压缩入口 */
  const snap = useContextSnapshot(p.sessionId ?? undefined);
  const { compactActiveSession, streaming } = useNeoxRuntime();
  const [compacting, setCompacting] = React.useState(false);
  /* 指挥模式这一层: ConductorChip 公布的可选项 */
  const [cond, setCond] = React.useState(getConductorMenuState);
  React.useEffect(() => {
    const on = () => setCond(getConductorMenuState());
    window.addEventListener(CONDUCTOR_MENU_STATE_EVENT, on);
    return () => window.removeEventListener(CONDUCTOR_MENU_STATE_EVENT, on);
  }, []);
  const setConductor = (cfg: SavedConductor | null) => window.dispatchEvent(new CustomEvent(CONDUCTOR_SET_EVENT, { detail: cfg }));
  const api = (window as any).neox;
  const loadMcp = React.useCallback(async () => {
    const [list, on] = await Promise.all([api?.mcpList?.().catch(() => []) ?? [], api?.mcpGetEnabled?.().catch(() => true) ?? true]);
    setMcp({ on: !!on, list: list ?? [] });
  }, [api]);
  React.useEffect(() => {
    if (level === 'outputstyle' && !styles) void fetchStyles().then((r) => setStyles(r.styles)).catch(() => setStyles([]));
    if (level === 'mcp' && !mcp) void loadMcp();
  }, [level, styles, mcp, loadMcp]);
  React.useEffect(() => {
    const h = (ev: Event) => setCloudActive(!!(ev as CustomEvent).detail?.cloudActive);
    window.addEventListener('neox:active-session-cloud-state', h as EventListener);
    window.dispatchEvent(new CustomEvent('neox:request-cloud-state'));
    return () => window.removeEventListener('neox:active-session-cloud-state', h as EventListener);
  }, []);

  const update = React.useCallback(() => {
    const a = p.anchorRef.current;
    if (!a) return;
    const boxEl = a.closest('.atl-composer__box') as HTMLElement | null;
    const box = (boxEl ?? a).getBoundingClientRect();
    /* 12-03: 从输入框里那枚用量环单开的「上下文」卡 (lockLevel) 560-640 宽右缘对齐;
     * 普通「+」菜单收口到紧凑 296px，告别 540px 全宽留白空洞；点进上下文子层再舒展至 540px。 */
    const lockedCard = !!p.lockLevel;
    const wideContext = lockedCard || level === 'context';
    const w = lockedCard
      ? Math.min(640, window.innerWidth - 2 * MARGIN)
      : wideContext
        ? Math.min(540, Math.max(MIN_W, box.width), window.innerWidth - 2 * MARGIN)
        : Math.min(296, Math.max(MIN_W, box.width), window.innerWidth - 2 * MARGIN);
    const anchorBox = a.getBoundingClientRect();
    const left = lockedCard
      ? Math.max(MARGIN, Math.min(anchorBox.right - w, window.innerWidth - w - MARGIN))
      : Math.max(MARGIN, Math.min(boxEl ? box.left : box.left - 6, window.innerWidth - w - MARGIN));
    const h = ref.current?.scrollHeight ?? 320;
    const spaceAbove = box.top - MARGIN - GAP;
    const spaceBelow = window.innerHeight - box.bottom - MARGIN - GAP;
    const inMiddle = (box.top + box.bottom) / 2 < window.innerHeight * 0.6;
    const above = inMiddle
      ? (spaceBelow >= h ? false : spaceAbove >= h ? true : spaceAbove > spaceBelow)
      : (spaceAbove >= h ? true : spaceBelow >= h ? false : spaceAbove > spaceBelow);
    setPlace(above ? 'above' : 'below');
    setStyle(above
      ? { position: 'fixed', left, width: w, bottom: window.innerHeight - box.top + GAP, maxHeight: Math.max(120, spaceAbove), zIndex: Z }
      : { position: 'fixed', left, width: w, top: box.bottom + GAP, maxHeight: Math.max(120, spaceBelow), zIndex: Z });
  }, [p.anchorRef, p.lockLevel, level]);
  React.useLayoutEffect(() => {
    update();
    const raf = requestAnimationFrame(update);
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => { cancelAnimationFrame(raf); window.removeEventListener('resize', update); window.removeEventListener('scroll', update, true); };
  }, [update]);
  React.useLayoutEffect(() => { update(); }, [level, styles, mcp, cond, update]);

  /* 外点关; Esc 在二层先回一级 */
  React.useEffect(() => {
    const down = (e: PointerEvent) => {
      const n = e.target as Node;
      if (ref.current?.contains(n) || p.anchorRef.current?.contains(n)) return;
      p.onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing || e.keyCode === 229) return;
      e.preventDefault(); e.stopPropagation();
      if (level && !p.lockLevel) setLevel(null); else p.onClose();
    };
    document.addEventListener('pointerdown', down, true);
    document.addEventListener('keydown', key, true);
    return () => { document.removeEventListener('pointerdown', down, true); document.removeEventListener('keydown', key, true); };
  }, [p, level]);

  const pick = (fn: () => unknown) => () => { void fn(); p.onClose(); };
  const pct = typeof p.contextPct === 'number' ? `${Math.round(p.contextPct)}%` : '—';

  const rows: Row[] = [
    {
      id: 'chatmode', label: t('对话方式', 'Mode'),
      hint: p.chatMode ? t('聊天', 'Chat') : 'Agent',
      icon: strokeIcon(<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22z" />),
      opts: () => ({
        opts: [
          { id: 'agent', art: NeoxIllus.modeAgent, label: 'Agent', hint: t('读写文件、跑命令、上网查, 做完再汇报', 'Files, commands and web, works to the end'), on: !p.chatMode, onPick: pick(() => p.onChatMode(false)) },
          { id: 'chat', art: NeoxIllus.modeChat, label: t('聊天', 'Chat'), hint: t('只对话, 能搜索和画图, 回得快', 'Talk, search and draw — fastest'), on: p.chatMode, onPick: pick(() => p.onChatMode(true)) },
        ],
      }),
    },
    {
      id: 'outputstyle', label: t('回复风格', 'Reply style'), hint: outputStyleLabel(outputStyle, isZh),
      icon: strokeIcon(<path d="M21 5H3M15 12H3M17 19H3" />),
      opts: () => {
        const ART: Record<string, string> = { standard: NeoxIllus.styleStandard, concise: NeoxIllus.styleConcise, detailed: NeoxIllus.styleDetailed, code_only: NeoxIllus.styleCode };
        const HINT: Record<string, [string, string]> = {
          standard: ['结果 + 关键理由', 'Result plus key reasoning'],
          concise: ['先说结果, 不复述', 'Result first, no recap'],
          detailed: ['每个决定附理由', 'Reasoning behind each decision'],
          code_only: ['代码和路径, 几乎不写字', 'Code and paths, almost no prose'],
        };
        return {
          opts: styles && styles.map((s) => ({
            id: s.id,
            art: ART[s.id] ?? NeoxIllus.fitNote,
            label: s.builtin ? outputStyleLabel(s.id, isZh) : s.name,
            hint: HINT[s.id] ? (isZh ? HINT[s.id]![0] : HINT[s.id]![1]) : (s.description || t('你自己写的风格', 'Your own style')),
            on: s.id === outputStyle,
            onPick: pick(() => setOutputStyle(s.id).catch(() => {})),
          })),
        };
      },
    },
    {
      id: 'files', sepBefore: true, label: t('附件', 'Attach'),
      /* 12-05: 第一层只写状态 / 当前值, 不写解释句 (「标题 + 灰色解释」一排读着像说明书, 见「界面不放解释文字」) */
      hint: p.attachmentCount > 0 ? t(`已带 ${p.attachmentCount} 项`, `${p.attachmentCount} attached`) : undefined,
      icon: strokeIcon(<path d="m16 6-8.41 8.59a2 2 0 0 0 2.83 2.83l8.49-8.48a4 4 0 0 0-5.66-5.66l-8.49 8.48a6 6 0 0 0 8.49 8.49l8.48-8.48" />),
      onClick: p.onPickFiles, disabled: p.disabled,
    },
    ...(p.hideVoice ? [] : [{
      id: 'voice', label: t('语音输入', 'Voice'), hint: kbd('mod+shift+m'),
      icon: strokeIcon(<><rect x="9" y="2" width="6" height="13" rx="3" /><path d="M19 10v2a7 7 0 0 1-14 0v-2M12 19v3" /></>),
      onClick: p.onVoice,
    }]),
    ...(p.chatMode ? [] : [{
      id: 'skills', label: t('技能', 'Skills'),
      icon: strokeIcon(<><path d="M9.94 14.06 8 20l-1.94-5.94L0 12l6.06-1.94L8 4l1.94 6.06L16 12z" transform="translate(2 -1) scale(.92)" /><path d="M19 3v4M21 5h-4" /></>),
      onClick: p.onSkills,
    }, {
      id: 'reqmode', label: t('请求模式', 'Request mode'),
      hint: requestModeName(profile === 'lean' ? 'lean' : 'full', isZh),
      icon: strokeIcon(<path d="m12 14 4-4M3.34 19a10 10 0 1 1 17.32 0" />),
      opts: () => ({
        opts: [
          { id: 'full', art: NeoxIllus.work, label: requestModeName('full', isZh), hint: t('开局约 17–26K token · 完整规范和常用工具, 复杂任务最稳', '~17–26K tokens · full guidance and tools'), on: profile === 'full', onPick: pick(() => setContextProfile('full').catch(() => {})) },
          { id: 'lean', art: NeoxIllus.quota, label: requestModeName('lean', isZh), hint: t('开局约 3K token · 6 个基础工具, 其余按需解锁', '~3K tokens · 6 basic tools, rest on demand'), on: profile === 'lean', onPick: pick(() => setContextProfile('lean').catch(() => {})) },
        ],
      }),
    }, {
      id: 'conductor', label: t('指挥模式', 'Conductor mode'),
      hint: readSavedConductor(p.sessionId) ? t('已开启', 'On') : undefined,
      icon: strokeIcon(<path d="M15 4V2M15 16v-2M8 9h2M20 9h2M17.8 11.8 19 13M17.8 6.2 19 5M3 21l9-9M12.2 6.2 11 5" />),
      /* 12-01: 不再弹面板 —— 开关 / 干活模型 / 花费上限 都在这一层里点 */
      opts: () => {
        if (!cond) return { opts: null };
        const saved = cond.saved;
        const srcName = (k: 'sub' | 'payg' | 'byok') => (k === 'sub' ? t('订阅', 'Plan') : k === 'payg' ? t('按量', 'Pay-as-you-go') : 'BYOK');
        const brand = (m: { id: string; name: string; providerId?: string }) => {
          const b = inferProviderBrand({ id: m.id, name: m.name, providerId: m.providerId });
          return b !== 'generic' ? <ProviderBrandIcon brand={b} size={15} /> : undefined;
        };
        return {
          opts: [
            {
              id: '__on', art: NeoxIllus.modeAgent, label: t('指挥模式', 'Conductor mode'), hint: t('贵模型规划、派活、验收, 便宜模型写代码', 'Strong model plans, cheap model codes'),
              toggle: true, on: !!saved, disabled: !saved && !cond.recommendedId,
              onPick: () => setConductor(saved ? null : { limitUsd: 0, workerId: cond.recommendedId }),
            },
            ...cond.groups.flatMap((g, gi) => g.models.map((m, i) => ({
              id: `w:${m.id}`,
              section: i === 0 ? (gi === 0 ? `${t('干活模型', 'Worker model')} · ${srcName(g.key)}` : srcName(g.key)) : undefined,
              icon: brand(m), label: m.name,
              hint: m.id === cond.recommendedId ? t('推荐', 'Recommended') : undefined,
              on: saved?.workerId === m.id,
              onPick: () => setConductor({ limitUsd: saved?.limitUsd ?? 0, workerId: m.id }),
            }))),
            ...cond.presets.map((n, i) => ({
              id: `l:${n}`, section: i === 0 ? t('花费上限', 'Spend limit') : undefined,
              label: n === 0 ? t('不限', 'No limit') : `$${n}`, on: !!saved && saved.limitUsd === n, disabled: !saved,
              onPick: () => { if (saved) setConductor({ workerId: saved.workerId, limitUsd: n }); },
            })),
            /* 12-02: 自定义金额 / 换指挥模型 —— 菜单里只放常用档, 这两样进完整设置 */
            {
              id: '__more', label: t('自定义上限、换指挥模型…', 'Custom limit, change lead model…'),
              icon: strokeIcon(<><circle cx="12" cy="12" r="3" /><path d="M12 2v3M12 19v3M2 12h3M19 12h3" /></>),
              onPick: pick(() => p.onConductor()),
            },
          ],
        };
      },
    }]),
  ];
  const second: Row[] = [];
  if (!p.hideContext) second.push({
    id: 'context', label: t('上下文', 'Context'), hint: t(`已用 ${pct}`, `${pct} used`),
    icon: strokeIcon(<><circle cx="12" cy="12" r="9" /><path d="M12 3a9 9 0 0 1 9 9h-9z" /></>),
    /* 12-01: 不再弹量筒大卡 —— 用量 / 构成 / 压缩 都在这一层 */
    custom: () => {
      const used = pos(p.contextUsed) || pos(snap?.tokensUsed);
      const max = pos(p.contextMax) || pos(snap?.contextWindow);
      const compactAt = max ? autoCompactThresholdFor(max) : 0;
      const disabled = !used ? t('还没有上下文', 'No context yet') : streaming && !compacting ? t('本轮结束后可压缩', 'Available after this turn') : null;
      /* 12-10 重排见 ContextUsagePanel: 压缩 / 设置收成右上角图标, 右栏 = 额度 + 缓存 (本次请求 / 本会话) */
      return (
        <ContextUsagePanel
          isZh={isZh}
          used={used}
          max={max}
          compactAt={compactAt}
          untilCompact={max ? Math.max(0, compactAt - used) : 0}
          breakdown={snap?.breakdown}
          sessionCache={p.sessionId ? snap?.sessionCache : null}
          latestRequest={p.sessionId ? snap?.latestRequestUsage : null}
          compactDisabled={disabled}
          compacting={compacting}
          onCompact={async () => {
            setCompacting(true);
            try { await compactActiveSession(); } catch { /* 失败在时间线里报 */ } finally { setCompacting(false); }
            p.onClose();
          }}
          onSettings={pick(() => window.dispatchEvent(new CustomEvent('neox:open-settings', { detail: { tab: 'context' } })))}
        />
      );
    },
  });
  if (!hideMcp) second.push({
    id: 'mcp', label: 'MCP',
    icon: strokeIcon(<path d="M12 22v-5M9 8V2M15 8V2M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8z" />),
    opts: () => ({
      opts: mcp && [
        { id: '__all', art: NeoxIllus.mcp, label: t('启用 MCP', 'Enable MCP'), hint: t('关掉后 Agent 不用任何外部工具', 'Off = no external tools'), toggle: true, on: mcp.on, onPick: () => { void api?.mcpSetEnabled?.(!mcp.on).then(loadMcp).catch(() => {}); } },
        ...mcp.list.map((s) => ({
          id: `${s.scope ?? ''}:${s.id}`, label: s.name || s.id, hint: s.transport, toggle: true, on: s.enabled !== false, disabled: !mcp.on || !s.scope,
          onPick: () => { void api?.mcpUpdate?.(s.scope, s.id, { enabled: s.enabled === false }).then(loadMcp).catch(() => {}); },
        })),
      ],
      empty: t('还没有接任何 MCP 服务', 'No MCP servers yet'),
      foot: { label: t('管理 MCP', 'Manage MCP'), onClick: pick(() => window.dispatchEvent(new CustomEvent('neox:open-settings', { detail: { tab: 'mcp' } }))) },
    }),
  });
  if (!hideApproval) {
    const ART: Record<string, string> = { auto: NeoxIllus.permAuto, manual: NeoxIllus.permManual, dangerous: NeoxIllus.permYolo };
    const HINT: Record<string, [string, string]> = {
      auto: ['日常改、删、跑命令直接做, 删系统目录 / 强推主分支才问你', 'Everyday work runs; asks before wiping system folders / force-pushing main'],
      manual: ['改文件、跑命令每一步都等你确认', 'Every edit and command waits for your OK'],
      dangerous: ['所有操作直接执行, 一次都不问', 'Everything runs, nothing asks'],
    };
    second.push({
      id: 'approval', label: t('权限模式', 'Permissions'), hint: p.approvalOptions.find((o) => o.key === approvalMode)?.label,
      icon: strokeIcon(<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" />),
      opts: () => ({
        opts: p.approvalOptions.map((o) => ({
          id: o.key, art: ART[o.key], label: o.label, hint: HINT[o.key] ? (isZh ? HINT[o.key]![0] : HINT[o.key]![1]) : undefined,
          on: o.key === approvalMode, onPick: pick(() => p.onApproval(o.key)),
        })),
      }),
    });
  }
  if (!hideRunDest) {
    const cloudBlocked = cloudNotOpen || (!!p.selectedProviderId && !isNeoxCloudProviderId(p.selectedProviderId));
    second.push({
      id: 'rundest', label: t('运行位置', 'Run target'), hint: cloudActive ? t('云端', 'Cloud') : t('本地', 'Local'),
      icon: strokeIcon(<><rect x="2" y="3" width="20" height="14" rx="2" /><path d="M8 21h8M12 17v4" /></>),
      opts: () => ({
        opts: [
          { id: 'local', art: NeoxIllus.runLocal, label: t('本地', 'Local'), hint: t('在这台电脑上跑 · 关掉电脑任务就停', 'This computer · stops when it sleeps'), on: !cloudActive, disabled: cloudActive, onPick: p.onClose },
          {
            id: 'cloud', art: NeoxIllus.runCloud, label: t('云端', 'Cloud'),
            hint: cloudBlocked && !cloudActive ? (cloudNotOpen ? t('暂未开放', 'Not available yet') : t('需要云端模型', 'Needs a cloud model')) : t('关机、合盖也不停 · 手机上看进度', 'Keeps going when the lid is shut'),
            on: cloudActive, disabled: cloudBlocked && !cloudActive,
            onPick: pick(() => { if (!cloudActive) window.dispatchEvent(new CustomEvent('neox:request-push-current-to-cloud')); }),
          },
        ],
      }),
    });
  }
  if (second.length) second[0] = { ...second[0]!, sepBefore: true };
  rows.push(...second);

  const cur = level ? rows.find((r) => r.id === level && (r.opts || r.custom)) : undefined;
  const sub = cur?.opts?.();

  return createPortal(
    <div
      ref={ref}
      className={`atl-plusmenu${p.closing ? ' is-closing' : ''}${cur?.id === 'context' ? ' atl-plusmenu--context' : ''}`}
      role={p.lockLevel ? 'dialog' : 'menu'}
      aria-label={cur?.id === 'context' ? t('上下文用量', 'Context usage') : undefined}
      data-level={cur?.id ?? 'root'}
      data-place={place}
      style={style ?? { position: 'fixed', left: -9999, top: -9999, width: MIN_W, zIndex: Z }}
    >
      {!cur ? (
        <div key="root" className="nx-pm__level">
          {rows.map((r) => (
            <React.Fragment key={r.id}>
              {r.sepBefore && <div className="atl-plusmenu__sep" role="separator" />}
              <button
                type="button"
                role="menuitem"
                aria-haspopup={r.opts || r.custom ? 'menu' : undefined}
                className="atl-plusmenu__item"
                disabled={r.disabled}
                onClick={() => { if (r.opts || r.custom) setLevel(r.id); else { p.onClose(); r.onClick?.(); } }}
              >
                <span className="atl-plusmenu__icon" aria-hidden="true">{r.icon}</span>
                <span className="atl-plusmenu__body">
                  <span className="atl-plusmenu__label">{r.label}</span>
                  {r.hint && <span className="atl-plusmenu__hint">{r.hint}</span>}
                </span>
                {(r.opts || r.custom) && <Chev />}
              </button>
            </React.Fragment>
          ))}
          <div className="nx-pm__director"><DirectorPickerRow /></div>
        </div>
      ) : (
        <div key={cur.id} className="nx-pm__level is-sub">
          {/* 单开的一层 (lockLevel, 如输入框里的用量环) 没有上一层可回: 不画返回箭头和标题行 */}
          {!p.lockLevel && (
            <>
              <button type="button" className="atl-plusmenu__item nx-pm__back" onClick={() => setLevel(null)}>
                <span className="atl-plusmenu__icon" aria-hidden="true"><Chev back /></span>
                <span className="atl-plusmenu__body"><span className="atl-plusmenu__label">{cur.label}</span></span>
              </button>
              <div className="atl-plusmenu__sep" role="separator" />
            </>
          )}
          {cur.custom?.()}
          {!cur.custom && sub?.opts === null && <div className="nx-pm__empty neox-text-shimmer">{t('读取中…', 'Loading…')}</div>}
          {sub?.opts && sub.opts.length === 0 && <div className="nx-pm__empty">{sub.empty ?? t('没有可选项', 'Nothing here')}</div>}
          {sub?.opts?.map((o) => (
            <React.Fragment key={o.id}>
              {o.section && <div className="nx-pm__section">{o.section}</div>}
              <button
                type="button"
                role={o.toggle ? 'menuitemcheckbox' : 'menuitemradio'}
                aria-checked={!!o.on}
                className={`atl-plusmenu__item nx-pm__opt${o.on && !o.toggle ? ' is-on' : ''}`}
                disabled={o.disabled}
                onClick={o.onPick}
              >
                <span className="atl-plusmenu__icon nx-pm__art" aria-hidden="true">
                  {o.art ? <img src={o.art} alt="" draggable={false} /> : o.icon ?? <span className="nx-pm__dot" data-on={o.on ? '1' : '0'} />}
                </span>
                <span className="atl-plusmenu__body">
                  <span className="atl-plusmenu__label">{o.label}</span>
                  {o.hint && <span className="atl-plusmenu__hint">{o.hint}</span>}
                </span>
                {o.toggle
                  ? <span className={`nx-pm__switch${o.on ? ' is-on' : ''}`} aria-hidden><span /></span>
                  : (o.on ? <Check /> : null)}
              </button>
            </React.Fragment>
          ))}
          {sub?.foot && (
            <>
              <div className="atl-plusmenu__sep" role="separator" />
              <button type="button" className="atl-plusmenu__item" onClick={sub.foot.onClick}>
                <span className="atl-plusmenu__icon" aria-hidden="true">{strokeIcon(<><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" /><circle cx="12" cy="12" r="3" /></>)}</span>
                <span className="atl-plusmenu__body"><span className="atl-plusmenu__label">{sub.foot.label}</span></span>
              </button>
            </>
          )}
        </div>
      )}
    </div>,
    document.body,
  );
};
