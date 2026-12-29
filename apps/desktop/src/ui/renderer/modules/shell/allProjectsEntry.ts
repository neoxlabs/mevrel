import { useAgentModeVariant } from '../../hooks/useAgentModeVariant';

export interface AllProjectsEntry {
  label: string;
  open: () => void;
}

/** 纯函数 (单测测这个): 模式项目叫法 → 入口名 */
export function allProjectsLabel(projectsLabel: string | null | undefined, zh: boolean): string {
  if (!projectsLabel) return zh ? '全部项目' : 'All projects';
  return zh ? `全部${projectsLabel}` : `All ${projectsLabel.toLowerCase()}`;
}

export function useAllProjectsEntry(onShowWorkspacePanel: (() => void) | undefined, zh: boolean): AllProjectsEntry | null {
  const projectsLabel = useAgentModeVariant().projectsLabel ?? null;
  if (projectsLabel) {
    return {
      label: allProjectsLabel(projectsLabel, zh),
      open: () => { window.dispatchEvent(new CustomEvent('neox:open-work-projects')); },
    };
  }
  if (!onShowWorkspacePanel) return null;
  return { label: allProjectsLabel(null, zh), open: () => onShowWorkspacePanel() };
}
