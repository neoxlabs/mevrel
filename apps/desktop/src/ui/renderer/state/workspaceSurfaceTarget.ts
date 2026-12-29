// File and Git panels don't require a conversation. This is a Surface UI-state
// key, never a chat/agent ID. Match the pool already used by IdeFileSidebar.
import { isAbsPath } from '../utils/pathUtils';

export function workspaceSurfaceKey(sessionId?: string | null, workspace?: string | null): string {
  return sessionId || (workspace && isAbsPath(workspace) ? workspace : '');
}
export function isWorkspacePanel(kind: unknown): boolean {
  return kind === 'files' || kind === 'git';
}
export async function manualSurfaceKey(
  kind: unknown, sessionId: string | null | undefined, workspace: string | null | undefined,
  createSession: () => Promise<{ id: string } | null | undefined>,
): Promise<string> {
  if (isWorkspacePanel(kind)) return workspaceSurfaceKey(sessionId, workspace);
  return sessionId || (await createSession())?.id || '';
}
