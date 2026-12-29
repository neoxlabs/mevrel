import { useCallback } from 'react';
import type { DockTool } from './SidebarToolDock';
import { useAgentModeVariant } from '../../hooks/useAgentModeVariant';
import { isTeamEnabled, teamUnavailableReason } from '../../pages/team/teamAvailability';
import { showFeatureIntro } from '../../components/featureIntro/FeatureIntro';
import { dispatchHint } from '../../components/notifyEvents';
import { SETTINGS_INITIAL_TAB_KEY } from './sidebarPersist';

export interface DockToolHandlers {
  onOpenSettings?: () => void;
  onOpenSkills?: () => void;
  onOpenMcp?: () => void;
  onOpenKnowledgeBase?: () => void;
  onOpenImageStudio?: () => void;
  onOpenPlugins?: () => void;
  onOpenLibrary?: () => void;
  onOpenTeam?: () => void;
  /** 定时任务页 (12-04 起也进「⋯」, 侧栏顶上另有一行) */
  onOpenAutomations?: () => void;
}

export function useDockTools(h: DockToolHandlers, isZh: boolean): DockTool[] {
  const modeVariant = useAgentModeVariant();
  const { onOpenSettings } = h;
  const openSettingsTab = useCallback((tab: 'mcp' | 'skills' | 'memory') => {
    try { localStorage.setItem(SETTINGS_INITIAL_TAB_KEY, tab); } catch { /* ignore */ }
    if (onOpenSettings) { onOpenSettings(); return; }
    dispatchHint(isZh ? '请从设置页打开该功能' : 'Open this feature from Settings', 'info');
  }, [isZh, onOpenSettings]);

  return ([
    { id: 'skills', label: isZh ? '技能' : 'Skills', title: isZh ? '技能' : 'Skills',
      onClick: () => { (h.onOpenSkills ?? (() => openSettingsTab('skills')))(); showFeatureIntro('skills'); } },
    /* Work 藏 MCP (不写代码的人不需要 MCP 协议概念; 输入框里的 MCP 入口也是 Work 藏) */
    !modeVariant.isWork && { id: 'mcp', label: 'MCP', title: isZh ? 'MCP 工具' : 'MCP tools',
      onClick: () => { (h.onOpenMcp ?? (() => openSettingsTab('mcp')))(); showFeatureIntro('mcp'); } },
    { id: 'knowledge', label: isZh ? '知识库' : 'Knowledge', title: isZh ? '知识库 — 长期记忆 / 参考资料' : 'Knowledge base — long-term memory & references',
      onClick: () => { (h.onOpenKnowledgeBase ?? (() => openSettingsTab('memory')))(); showFeatureIntro('knowledge'); } },
    h.onOpenImageStudio && { id: 'image', label: isZh ? '图片' : 'Images', title: isZh ? '图片工作台 (直连出图, 不占对话)' : 'Image studio (direct generation, no chat)',
      onClick: h.onOpenImageStudio },
    h.onOpenAutomations && { id: 'automations', label: isZh ? '定时任务' : 'Scheduled', title: isZh ? '定时任务' : 'Scheduled tasks',
      onClick: h.onOpenAutomations },
    { id: 'plugins', label: isZh ? '插件' : 'Plugins', title: isZh ? '插件管理 — 扩展模块 / 市场 / 本地安装' : 'Plugins — modules, marketplace, local install',
      onClick: h.onOpenPlugins, disabled: !h.onOpenPlugins },
    /* 成品架: 只在 Work (Code 有完整文件树) */
    modeVariant.isWork && h.onOpenLibrary && { id: 'library', label: isZh ? '成品架' : 'Shelf', title: isZh ? '成品架 — 所有任务做出来的东西' : 'Shelf — everything Mevrel has produced',
      onClick: h.onOpenLibrary },
    /* 团队: 按能力位置灰 (见 pages/team/teamAvailability.ts) */
    h.onOpenTeam && (() => {
      const teamOpen = isTeamEnabled();
      return { id: 'team', label: isZh ? '团队' : 'Team',
        title: teamOpen ? (isZh ? '团队 · Team 集群' : 'Team cluster') : teamUnavailableReason(isZh),
        onClick: () => { if (teamOpen) h.onOpenTeam!(); }, disabled: !teamOpen, unavailable: !teamOpen };
    })(),
  ].filter(Boolean) as DockTool[]);
}
