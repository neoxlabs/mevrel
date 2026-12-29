/**
 * ⌘K 面板 = 消息全文搜索 + 跳转 / 命令 (11-29 清单 9.2)。
 * 只在打开时挂载: 命令清单要读全部会话 / 主题状态, 关着的时候不该跟着流式输出一起重算。
 */
import React from 'react';
import type { Session } from '../../../shared/ipc';
import { useI18n } from '../../hooks/useI18n';
import SessionSearchPalette from './SessionSearchPalette';
import { usePaletteCommands } from './usePaletteCommands';

export interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  sessions: Session[];
  currentSessionId?: string | null;
  workspaces: Array<{ path: string; name?: string }>;
  currentWorkspace?: string;
  onSelectSession: (id: string) => void;
  onSelectWorkspace?: (path: string) => void;
  onNewSession: () => void;
  onOpenSettings?: () => void;
  /** 打开时预填的关键词 (侧栏「搜内容」) */
  initialQuery?: string;
}

const Inner: React.FC<CommandPaletteProps> = (p) => {
  const { isZh } = useI18n();
  /* 子 Agent 的会话 (派活时开的, 英文任务名「Add square to math.js」) 不当成你的会话列出 —— 侧栏也不列它们 (12-03 审计) */
  const sessions = React.useMemo(() => p.sessions.filter((s) => !(s as { parentSessionId?: string | null }).parentSessionId), [p.sessions]);
  const commands = usePaletteCommands({ ...p, sessions, isZh });
  return <SessionSearchPalette open onClose={p.onClose} sessions={sessions} onSelect={p.onSelectSession} commands={commands} initialQuery={p.initialQuery} />;
};

export const CommandPalette: React.FC<CommandPaletteProps> = (p) => (p.open ? <Inner {...p} /> : null);

export default CommandPalette;
