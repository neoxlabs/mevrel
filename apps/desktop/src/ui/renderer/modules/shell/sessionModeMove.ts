type Api = {
  workProjectMoveSessionMode?: (sessionId: string, mode: string) => Promise<{ ok: boolean; workspacePath?: string | null; taskDir?: string | null; error?: string }>;
  setAgentMode?: (sessionId: string, mode: string) => Promise<{ ok?: boolean; agentMode?: string; workspacePath?: string }>;
  setSessionWorkspacePath?: (sessionId: string, workspacePath: string) => Promise<{ ok?: boolean; error?: string }>;
};
const api = (): Api => ((window as { neox?: Api }).neox ?? {});

export type MovableMode = 'work' | 'code';
export const MOVABLE_MODES: readonly MovableMode[] = ['work', 'code'];

/** 纯函数 (单测测这个): 右键「移到…模式」里列哪些 —— 开通了的、不是它现在的; Pilot / 出图会话不参与 */
export function moveTargets(current: string | null | undefined, entitled: Record<string, boolean>): MovableMode[] {
  /* 下线的旧模式值按办公算 */
  const cur = current === 'assistant' || current === 'legal' ? 'work' : current;
  return MOVABLE_MODES.filter((m) => m !== cur && entitled[m] !== false);
}

export async function moveSessionToMode(sessionId: string, mode: MovableMode, currentWorkspace?: string | null): Promise<void> {
  const a = api();
  if (!a.workProjectMoveSessionMode || !a.setAgentMode || !a.setSessionWorkspacePath) throw new Error('这个版本不支持');
  const moved = await a.workProjectMoveSessionMode(sessionId, mode);
  if (!moved?.ok) throw new Error(moved?.error || '任务文件夹没搬过去');
  await a.setAgentMode(sessionId, mode);
  const ws = moved.workspacePath || currentWorkspace;
  if (ws) {
    const r = await a.setSessionWorkspacePath(sessionId, ws);
    if (r && r.ok === false) throw new Error(r.error || '工作区没改过去');
  }
}
