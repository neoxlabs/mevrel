/**
 * Orch 渲染层报名 (由 ui/renderer/main.tsx 的 glob 加载; 纯净版删掉 editions/orch 即可)。
 * Orch = 叠在 Code 上的模式: 会话池 / 工作区 / 时间线全是 Code 那套, 只换:
 *   · 左上字标 neox Orch
 *   · 侧栏只列 Orch 会话, 标题前带这家 Agent 的 logo
 *   · 「新建任务」先选哪家 (Codex / Claude Code …)
 */
import React, { useEffect, useReducer } from 'react';
import { registerModeModule, type OverlayMenuItem } from '../../../modules/shell/modeRegistry';
import wordmarkLight from '../assets/wordmark-light.webp';
import wordmarkDark from '../assets/wordmark-dark.webp';
import { AGENT_NAME, agentLogo, procNames } from './agentLogos';
import { agentOf, attachAgent, bindingOf, childrenOf, currentTask, listAgents, procsOf, showInRight, subscribeBindings, switchLead, type OrchAgent } from './orchStore';
import { HAS_CLI, openLeadTerminal } from './SessionLayer';
import { OrchNewTaskMenu } from './NewTaskMenu';
import { OrchComposerModelSlot } from './ComposerModelSlot';
import { OrchSessionLayer } from './SessionLayer';
import { OrchRightPanel } from './RightPanel';
import { OrchSettingsPage } from './SettingsPage';
import './orch.css';

/* 侧栏会话前: 这个任务里所有参与的 Agent 叠在一起 (主会话那家在最前), 一家只出现一次, 最多 3 个 */
const SessionLeading: React.FC<{ sessionId: string; size?: number }> = ({ sessionId, size = 16 }) => {
  const [, bump] = useReducer((x: number) => x + 1, 0);
  useEffect(() => subscribeBindings(bump), []);
  const lead = agentOf(sessionId);
  if (!lead) return null;
  const all = [lead, ...childrenOf(sessionId).map((c) => c.agent)].filter((a, i, arr) => arr.indexOf(a) === i).slice(0, 3);
  return (
    <span className={`orch-lead${all.length > 1 ? ' is-stack' : ''}`} style={{ ['--s' as string]: `${size}px` }}>
      {all.map((a, i) => agentLogo(a) && <img key={a} src={agentLogo(a)} alt="" draggable={false} style={{ zIndex: 3 - i }} />)}
    </span>
  );
};

/* 侧栏卡片右边的图: 这个任务里的各家 logo —— 主会话那家大、居中, 其余小的叠在右下角 (最多再两家) */
const SessionArt: React.FC<{ sessionId: string }> = ({ sessionId }) => {
  const [, bump] = useReducer((x: number) => x + 1, 0);
  useEffect(() => subscribeBindings(bump), []);
  const lead = agentOf(sessionId);
  if (!lead) return null;
  const others = childrenOf(sessionId).map((c) => c.agent).filter((a, i, arr) => a !== lead && arr.indexOf(a) === i).slice(0, 2);
  return (
    <span className={`neox-wb-art orch-art${others.length ? ' has-crew' : ''}`} aria-hidden="true">
      {agentLogo(lead) && <img className="orch-art__lead" src={agentLogo(lead)} alt="" draggable={false} />}
      {others.length > 0 && (
        <span className="orch-art__crew">
          {others.map((a, i) => agentLogo(a) && <img key={a} src={agentLogo(a)} alt="" draggable={false} style={{ ['--k' as string]: i }} />)}
        </span>
      )}
    </span>
  );
};

/* 右键菜单要同步给出项: 本机装了哪些家先缓存一份 */
let installed: OrchAgent[] = [];
void listAgents().then((l) => { installed = l.filter((a) => a.installed); });

const menuLogo = (agent: string) => (agentLogo(agent) ? <img className="orch-menu-logo" src={agentLogo(agent)} alt="" draggable={false} /> : undefined);

/**
 * 会话右键 (R4 稿):
 *   以终端打开     —— 主卡直接切到这家的原生 CLI
 *   在右卡打开     —— 把这个任务的那一家 (同一个 CLI 会话) 拉到当前任务的右卡里接着用
 *   换一家接着做 › —— 改由另一家接手, 输入框填好交接的话
 * 去掉 Neox 引擎才有的「推到云端 / 拉回本机 / 移到其他模式」。
 */
function sessionMenuItems(sessionId: string, zh: boolean): OverlayMenuItem[] {
  const b = bindingOf(sessionId);
  if (!b) return [];
  const name = procNames(procsOf(sessionId)).get(sessionId) ?? b.agent;
  const items: OverlayMenuItem[] = [];
  if (HAS_CLI.has(b.agent)) {
    items.push({ id: 'orch-terminal', label: zh ? '以终端打开' : 'Open in terminal', icon: menuLogo(b.agent), onClick: () => openLeadTerminal(sessionId) });
  }
  const task = currentTask();
  if (HAS_CLI.has(b.agent) && task && task !== sessionId) {
    items.push({
      id: 'orch-right', label: zh ? '在右卡打开' : 'Open in side card',
      icon: <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" aria-hidden><rect x="2" y="3" width="12" height="10" rx="2" /><path d="M9.5 3v10" /></svg>,
      onClick: () => { void attachAgent(task, b.agent, b.cwd, sessionId).then((id) => { if (id) showInRight(task, id); }); },
    });
  }
  const others = [{ id: 'neox', name: 'Mevrel' } as Pick<OrchAgent, 'id' | 'name'>, ...installed.filter((a) => a.id !== 'neox')].filter((a) => a.id !== b.agent);
  if (others.length) {
    items.push({
      id: 'orch-switch', label: zh ? '换一家接着做' : 'Continue with…',
      icon: <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M3 5h9l-2.5-2.5M13 11H4l2.5 2.5" /></svg>,
      submenu: others.map((a) => ({ id: `orch-switch-${a.id}`, label: AGENT_NAME[a.id] ?? a.name, icon: menuLogo(a.id), onClick: () => { void switchLead(sessionId, a.id, zh, name); } })),
    });
  }
  return items;
}

registerModeModule({
  id: 'orch',
  label: () => 'Orch',
  brand: { light: wordmarkLight, dark: wordmarkDark, alt: 'Mevrel Orch' },
  hint: (zh) => (zh ? '用本机的 Codex / Claude Code 干活' : 'Run Codex / Claude Code on this machine'),
  /* 设置 → 偏好 → Orch (叠在 Code 上时由 useAgentModeVariant 合并进设置页) */
  settingsPages: [{ id: 'orch', label: () => 'Orch', keywords: 'orch codex claude agent 服务商 权限 provider permission', icon: 'agents', Component: OrchSettingsPage }],
  overlay: {
    baseMode: 'code',
    claimsSession: (id) => !!agentOf(id),
    subscribe: subscribeBindings,
    SessionLeading,
    SessionArt,
    sessionMenu: { items: sessionMenuItems, hide: ['push', 'pull', 'move-mode'] },
    NewTaskMenu: OrchNewTaskMenu,
    ComposerModelSlot: OrchComposerModelSlot,
    /* 全部接管, 包括 Neox 自己当主力的会话: Orch 里没有 Director (分工由用户在右卡自己安排),
     * 模型选择统一用 Codex 式胶囊 —— Neox 的模型由输入框经 host 交过来 */
    ownsComposer: (id) => !!agentOf(id),
    SessionLayer: OrchSessionLayer,
    RightPanel: OrchRightPanel,
  },
});
