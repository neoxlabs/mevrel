import { assignTaskToProject, getWorkProjectFilter, isCurrentHomeProject } from '../modules/shell/workProjects';

/** 显式来源必须成功绑定，不能静默落入其他项目。 */
export async function bindSessionProject(sessionId: string, mode: string | null | undefined, opts?: { kind?: 'chat' | 'image'; projectDir?: string }): Promise<string | null> {
  const dir = opts?.kind !== 'image' && mode === 'work' ? (opts?.projectDir ?? getWorkProjectFilter()) : null;
  if (opts?.projectDir && (!dir || !isCurrentHomeProject(dir))) throw new Error('来源项目当前不可用，请回到项目页面后重试。');
  if (!dir || !isCurrentHomeProject(dir)) return null;
  const taskDir = await assignTaskToProject(sessionId, dir);
  if (opts?.projectDir && !taskDir) throw new Error('未能将任务归入来源项目，请重试；尚未发送指令。');
  return taskDir;
}
