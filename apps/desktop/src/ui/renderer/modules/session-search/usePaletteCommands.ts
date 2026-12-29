/**
 * ⌘K 的命令清单 (11-29 清单 9.2): host 把会话 / 项目 / 回调给进来, 这里拼成 PaletteCommand[]。
 * 主题和背景配色直接调 appStore / glassTint —— 跟设置页同一条路, 不另造状态。
 */
import { useEffect, useMemo, useState } from 'react';
import type { Session } from '../../../shared/ipc';
import { useAppStore } from '../../../state/appStore';
import { THEME_PACKS } from '../../../state/themePacks';
import { GLASS_TINTS, GLASS_TINT_LABEL, GLASS_TINT_SWATCH, glassTintFamily, useGlassTint } from '../../state/glassTint';
import { HUB_LOGO, HUB_NAME } from '../agentHub/hubLogos';
import type { PaletteCommand } from './paletteCommands';

/** 跟主进程 agentHub/devPorts.ts 的 DevPort 同形 (渲染层不深引主进程模块) */
type DevPort = { port: number; pid: number; command: string; host: string; title?: string; status?: number; cwd?: string };

/* 短缓存 10s: 短时间内连续开关 ⌘K 不必重复跑 lsof + 本地探测 */
let portsCache: { at: number; data: DevPort[] } | null = null;
const PORTS_CACHE_TTL_MS = 10_000;

const PACK_SWATCH: Record<string, string> = {
  liulibasic: 'linear-gradient(160deg, #f6f1ea 0%, #e6dccf 100%)',
  obsidian: GLASS_TINT_SWATCH.dark.gold,
  frost: GLASS_TINT_SWATCH.light.ocean,
};

function ago(ts: number, zh: boolean): string {
  const m = Math.floor((Date.now() - ts) / 60_000);
  if (m < 1) return zh ? '刚刚' : 'now';
  if (m < 60) return zh ? `${m} 分钟前` : `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return zh ? `${h} 小时前` : `${h}h`;
  const d = Math.floor(h / 24);
  return zh ? `${d} 天前` : `${d}d`;
}

const openHub = (agentId?: string) => {
  window.dispatchEvent(new CustomEvent('neox:open-surface', { detail: { kind: 'hub', title: 'Agent Hub', source: { type: 'inline', content: '', mime: 'text/plain' }, byUser: true } }));
  if (agentId) window.setTimeout(() => window.dispatchEvent(new CustomEvent('neox:hub-open-agent', { detail: { agentId } })), 120);
};

export function usePaletteCommands(opts: {
  isZh: boolean;
  sessions: Session[];
  currentSessionId?: string | null;
  workspaces: Array<{ path: string; name?: string }>;
  currentWorkspace?: string;
  onSelectSession: (id: string) => void;
  onSelectWorkspace?: (path: string) => void;
  onNewSession: () => void;
  onOpenSettings?: () => void;
}): PaletteCommand[] {
  const { isZh: zh, sessions, currentSessionId, workspaces, currentWorkspace, onSelectSession, onSelectWorkspace, onNewSession, onOpenSettings } = opts;
  const { themePack, setThemePack } = useAppStore();
  const [tint, setTint] = useGlassTint();
  /* 9.3 本机端口: 面板打开时问一次主进程 (10s 内复开直接命中缓存) */
  const [ports, setPorts] = useState<DevPort[]>(() =>
    portsCache && Date.now() - portsCache.at < PORTS_CACHE_TTL_MS ? portsCache.data : [],
  );
  useEffect(() => {
    if (portsCache && Date.now() - portsCache.at < PORTS_CACHE_TTL_MS) return;
    let alive = true;
    const api = (window as unknown as { neox?: { devPortsList?: () => Promise<DevPort[]> } }).neox;
    void api?.devPortsList?.().then((r) => {
      if (!Array.isArray(r)) return;
      portsCache = { at: Date.now(), data: r };
      if (alive) setPorts(r);
    }).catch(() => {});
    return () => { alive = false; };
  }, []);

  return useMemo(() => {
    const out: PaletteCommand[] = [];
    out.push({ id: 'act:new', group: 'action', title: zh ? '新建任务' : 'New task', hint: '⌘N', keywords: 'new task chat session xinjian', run: onNewSession });
    out.push({ id: 'act:hub', group: 'action', title: zh ? '打开 Agent Hub' : 'Open Agent Hub', keywords: 'agent hub claude codex', run: () => openHub() });
    if (onOpenSettings) out.push({ id: 'act:settings', group: 'action', title: zh ? '打开设置' : 'Open settings', hint: '⌘,', keywords: 'settings preferences shezhi', run: onOpenSettings });

    for (const p of ports) {
      const dir = p.cwd?.split(/[\\/]/).filter(Boolean).pop();
      const url = `http://localhost:${p.port}`;
      out.push({
        id: `port:${p.port}`, group: 'port',
        title: `localhost:${p.port}${p.title ? ` · ${p.title}` : ''}`,
        hint: [dir, p.command].filter(Boolean).join(' · '),
        keywords: `port duankou dev server ${p.command} ${p.cwd ?? ''}`,
        run: () => window.dispatchEvent(new CustomEvent('neox:open-surface', { detail: { kind: 'web', source: { type: 'url', url }, title: p.title || `localhost:${p.port}`, byUser: true } })),
      });
    }

    const recent = [...sessions].filter((s) => s.id !== currentSessionId).sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0)).slice(0, 200);
    for (const s of recent) {
      const title = s.name?.trim() || s.firstMessagePreview?.trim() || (zh ? '未命名会话' : 'Untitled chat');
      const proj = (s.workspacePath || '').split(/[\\/]/).filter(Boolean).pop();
      out.push({ id: `s:${s.id}`, group: 'session', title, hint: proj || ago(s.updatedAt ?? s.createdAt, zh), keywords: `${s.firstMessagePreview ?? ''} ${proj ?? ''}`, run: () => onSelectSession(s.id) });
    }

    if (onSelectWorkspace) {
      for (const w of workspaces) {
        const name = w.name || w.path.split(/[\\/]/).filter(Boolean).pop() || w.path;
        out.push({ id: `p:${w.path}`, group: 'project', title: name, hint: w.path.replace(/^\/Users\/[^/]+/, '~'), keywords: `project xiangmu ${w.path}`, current: w.path === currentWorkspace, run: () => onSelectWorkspace(w.path) });
      }
    }

    for (const [id, name] of Object.entries(HUB_NAME)) {
      out.push({ id: `h:${id}`, group: 'hub', title: name, icon: HUB_LOGO[id], keywords: `agent hub ${id.replace(/_/g, ' ')}`, run: () => openHub(id) });
    }

    for (const p of THEME_PACKS) {
      const name = zh ? p.name.zh : p.name.en;
      out.push({ id: `t:${p.id}`, group: 'theme', title: `${zh ? '主题' : 'Theme'} · ${name}`, icon: PACK_SWATCH[p.id], keywords: `theme zhuti skin ${p.id} ${p.name.en}`, current: p.id === themePack.id, run: () => setThemePack(p.id) });
    }
    const fam = glassTintFamily(themePack.id);
    if (fam) {
      for (const t of GLASS_TINTS) {
        const label = GLASS_TINT_LABEL[fam][t];
        out.push({ id: `tint:${t}`, group: 'theme', title: `${zh ? '背景配色' : 'Background'} · ${zh ? label.zh : label.en}`, icon: GLASS_TINT_SWATCH[fam][t], keywords: `tint background color peise ${t} ${label.en}`, current: t === tint, run: () => setTint(t) });
      }
    }
    return out;
  }, [zh, ports, sessions, currentSessionId, workspaces, currentWorkspace, onSelectSession, onSelectWorkspace, onNewSession, onOpenSettings, themePack.id, setThemePack, tint, setTint]);
}
